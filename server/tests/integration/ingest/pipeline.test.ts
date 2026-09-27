import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { replayUnemitted } from '../../../src/ingest/jobs/outbox.js';
import * as batches from '../../../src/ingest/repo/batch.repo.js';
import { handleUpload, UploadError } from '../../../src/ingest/services/upload.service.js';
import { getSyncStatus } from '../../../src/ingest/services/status.service.js';
import { storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, csv, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

const upload = (env: TestEnv, content: Buffer, over: Record<string, string | undefined> = {}, name?: string) =>
  handleUpload(env.deps, tenantScope(env.tenantId), fields(env, over), file(content, name));

const process = (env: TestEnv, batchId: string) =>
  processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId });

const rawObjects = (env: TestEnv) => env.deps.storage.listKeys(tenantScope(env.tenantId), storePrefix(tenantScope(env.tenantId), env.storeId));

const incomingLeft = (env: TestEnv, batchId: string) => env.deps.incoming.exists(tenantScope(env.tenantId), env.storeId, batchId);

const testRows = (env: TestEnv) =>
  env.deps.db.$queryRaw<Array<{ order_no: string }>>`SELECT order_no FROM test_rows WHERE tenant_id = ${env.tenantId} AND store_id = ${env.storeId} ORDER BY order_no`;

const GOOD = (env: TestEnv) =>
  csv([
    `A1,P1,"1,234.50",2,2026-09-19 10:00:00,,${env.platformStoreId}`,
    `A2,P1,12.30,1,2026-09-19 11:00:00,加急,${env.platformStoreId}`,
  ]);

describe('上传与处理管道（003 T028）', () => {
  it('上传返回 202，处理后 SUCCEEDED；原始文件已保存、临时文件已删除、事件已发出、同步状态已更新', async () => {
    const env = await makeEnv();
    const r = await upload(env, GOOD(env));
    expect(r).toMatchObject({ httpStatus: 202, status: 'RECEIVED' });
    expect(env.enqueued).toEqual([{ name: 'ingest.process', data: { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId }, jobId: `process|${r.batchId}` }]);

    expect(await process(env, r.batchId)).toBe('SUCCEEDED');
    const b = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
    expect(b).toMatchObject({ status: 'SUCCEEDED', rowCount: 2, okCount: 2, errorCount: 0, ruleVersion: 'test.order@1' });
    expect(b?.eventEmittedAt).not.toBeNull();
    expect(await rawObjects(env)).toEqual([b?.rawObjectKey]);
    expect(await incomingLeft(env, r.batchId)).toBe(false);
    expect((await testRows(env)).map((x) => x.order_no)).toEqual(['A1', 'A2']);
    expect(env.published).toEqual([
      {
        type: 'ingest.completed',
        payload: { tenantId: env.tenantId, storeId: env.storeId, kind: 'ORDER', dateFrom: '2026-09-19', dateTo: '2026-09-19', ingestId: r.batchId },
        dedupeId: r.batchId,
      },
    ]);

    // 状态接口返回的上次同步时间、结果和卖家提示与批次一致（FR-019）
    const status = await getSyncStatus(env.deps, tenantScope(env.tenantId), env.storeId);
    expect(status.items).toEqual([
      { kind: 'ORDER', lastSuccessAt: expect.any(String), lastResult: 'SUCCEEDED', lastCount: 2, sellerMessage: '订单报表同步成功 2 条' },
    ]);
  });

  it('内容相同的文件再次上传 → DUPLICATE，返回已有批次，不入队', async () => {
    const env = await makeEnv();
    const first = await upload(env, GOOD(env));
    await process(env, first.batchId);
    const again = await upload(env, GOOD(env));
    expect(again).toEqual({ httpStatus: 200, batchId: first.batchId, status: 'DUPLICATE' });
    expect(env.enqueued).toHaveLength(1);
  });

  it('含个人信息的文件：拒收，对象存储和 incoming 目录中都没有残留', async () => {
    const env = await makeEnv();
    const r = await upload(env, csv([`A1,P1,10,1,2026-09-19 10:00:00,电话13812345678,${env.platformStoreId}`]));
    expect(await process(env, r.batchId)).toBe('REJECTED_PII');
    const b = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
    expect(b?.failure).toEqual({ code: 'PII_DETECTED', details: { columns: ['备注'], rules: ['phone'] } });
    expect(b?.rawObjectKey).toBeNull();
    expect(await rawObjects(env)).toEqual([]);
    expect(await incomingLeft(env, r.batchId)).toBe(false);
    expect(env.published).toEqual([]);
  });

  it('无法读取的文件：UNREADABLE，没有保存原始文件', async () => {
    const env = await makeEnv();
    const corrupt = await readFile(join(import.meta.dirname, '../../fixtures/ingest/corrupt.xlsx'));
    const r = await upload(env, corrupt, {}, 'orders.xlsx');
    expect(await process(env, r.batchId)).toBe('UNREADABLE');
    expect(await rawObjects(env)).toEqual([]);
    expect(await incomingLeft(env, r.batchId)).toBe(false);
  });

  it('报表中的店铺标识与绑定的店铺不一致 → REJECTED_STORE_MISMATCH', async () => {
    const env = await makeEnv();
    const r = await upload(env, csv(['A1,P1,10,1,2026-09-19 10:00:00,,OTHER-STORE']));
    expect(await process(env, r.batchId)).toBe('REJECTED_STORE_MISMATCH');
    expect(await rawObjects(env)).toEqual([]);
  });

  it('写入器抛错时事务回滚，0 行写入；重试时从头开始并成功', async () => {
    const env = await makeEnv();
    const r = await upload(env, GOOD(env));
    env.writerState.failNext = true;
    await expect(process(env, r.batchId)).rejects.toThrow('注入的写入器异常');
    expect(await testRows(env)).toEqual([]);
    const mid = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
    expect(mid?.status).toBe('PARSING');
    expect(env.published).toEqual([]);

    expect(await process(env, r.batchId)).toBe('SUCCEEDED');
    expect(await testRows(env)).toHaveLength(2);
  });

  it('提交后、发出事件前崩溃：重启后补发事件，只发一次', async () => {
    const env = await makeEnv();
    const r = await upload(env, GOOD(env));
    env.publishFailNext.value = true;
    await expect(process(env, r.batchId)).rejects.toThrow('注入的事件发送异常');
    const b = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
    expect(b?.status).toBe('SUCCEEDED');
    expect(b?.eventEmittedAt).toBeNull();

    await replayUnemitted(env.deps);
    expect(env.published.filter((p) => p.dedupeId === r.batchId)).toHaveLength(1);
    await replayUnemitted(env.deps);
    expect(env.published.filter((p) => p.dedupeId === r.batchId)).toHaveLength(1);
  });

  it('空报表（只有表头）→ SUCCEEDED，照常发出事件，日期范围取插件上报的范围（FR-018）', async () => {
    const env = await makeEnv();
    const r = await upload(env, csv([]), { rangeFrom: '2026-09-10', rangeTo: '2026-09-12' });
    expect(await process(env, r.batchId)).toBe('SUCCEEDED');
    expect(env.published[0]?.payload).toMatchObject({ dateFrom: '2026-09-10', dateTo: '2026-09-12' });
  });

  it('配额不足 → 429，有 REJECTED_QUOTA 批次记录，没有保存任何文件（FR-002）', async () => {
    const env = await makeEnv();
    env.quota.result = { ok: false, retryAfterSec: 600 };
    await expect(upload(env, GOOD(env))).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED', extra: { retryAfterSec: 600 } });
    const status = await getSyncStatus(env.deps, tenantScope(env.tenantId), env.storeId);
    expect(status.items[0]).toMatchObject({ lastResult: 'REJECTED_QUOTA', sellerMessage: '同步次数超出套餐额度，请稍后再试' });
    expect(env.enqueued).toEqual([]);
    expect(await rawObjects(env)).toEqual([]);
  });

  it('缺少部分必需列时仍能定位表头；订单号列里形似手机号的数字不会被误判为个人信息', async () => {
    const env = await makeEnv();
    const noTime = Buffer.from(['订单编号,商品编号,金额(元),数量,备注', '13812345678,P1,10,1,', '15912345678,P2,20,1,'].join('\n'));
    const r = await upload(env, noTime);
    expect(await process(env, r.batchId)).toBe('FORMAT_MISMATCH');
    const b = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
    expect(b?.failure).toEqual({ code: 'MISSING_COLUMNS', details: { missing: ['orderedAt'], unknown: [] } });
    expect(b?.rawObjectKey).not.toBeNull();
  });

  it('请求校验：其他租户的店铺 → 404；平台店铺不一致 → 409；文件过大 → 413；字段缺失 → 400', async () => {
    const env = await makeEnv();
    await expect(upload(env, GOOD(env), { storeId: 'someone-else' })).rejects.toMatchObject({ status: 404 });
    await expect(upload(env, GOOD(env), { platformStoreId: 'PDD-OTHER' })).rejects.toMatchObject({ status: 409, code: 'STORE_BINDING_MISMATCH' });
    await expect(upload(env, Buffer.alloc(2 * 1024 * 1024, 0x41))).rejects.toMatchObject({ status: 413 });
    await expect(upload(env, GOOD(env), { kind: 'BILL' })).rejects.toBeInstanceOf(UploadError);
    await expect(upload(env, GOOD(env), { downloadedAt: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(upload(env, GOOD(env), {}, 'orders.txt')).rejects.toMatchObject({ status: 400 });
  });
});
