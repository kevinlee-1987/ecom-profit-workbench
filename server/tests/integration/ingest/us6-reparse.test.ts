import { afterAll, describe, expect, it } from 'vitest';
import { processBatch, reparsingKey, RetryLaterError } from '../../../src/ingest/jobs/process.js';
import { ingestLockKey, reparse } from '../../../src/ingest/jobs/reparse.js';
import { requestReparse } from '../../../src/ingest/services/reparse.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { orderWriter } from '../../../src/ingest/writers.js';
import { tryLock } from '../../../src/shared/lock.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { orderCsv, orderLine, TEST_ORDER_SPEC } from '../../fixtures/ingest/test-order-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

/** 规则修正后的规格：「实收金额」列新增别名「商家实收」，ruleVersion 升级 */
const SPEC_V2 = {
  ...TEST_ORDER_SPEC,
  ruleVersion: 'test.order-full@2',
  requiredColumns: TEST_ORDER_SPEC.requiredColumns.map((c) => (c.field === 'sellerIncome' ? { ...c, aliases: ['实收金额', '商家实收'] } : c)),
};

async function orderEnv(spec = TEST_ORDER_SPEC): Promise<TestEnv> {
  const env = await makeEnv();
  env.deps.registry.registerSpec(spec);
  env.deps.registry.registerWriter('ORDER', orderWriter);
  return env;
}

const F1 = orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1' }), orderLine({ no: 'O2' })]);
const F3 = orderCsv('2026-09-22 08:00:00', [orderLine({ no: 'O1', status: '已签收' })]);
/** 平台改了列名：旧规则下缺「实收金额」列 → FORMAT_MISMATCH */
const F2 = Buffer.from(
  orderCsv('2026-09-21 08:00:00', [orderLine({ no: 'O2', status: '已发货' }), orderLine({ no: 'O3', at: '2026-09-20 09:00:00' })])
    .toString('utf8')
    .replace('实收金额', '商家实收'),
  'utf8',
);

async function upload(env: TestEnv, content: Buffer) {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(content));
  return processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId });
}

const orders = async (env: TestEnv) =>
  (
    await env.deps.db.order.findMany({ where: { tenantId: env.tenantId, storeId: env.storeId }, orderBy: { orderNo: 'asc' } })
  ).map((o) => ({ orderNo: o.orderNo, rawStatus: o.rawStatus, sellerIncome: o.sellerIncome.toFixed(4), bizDate: o.bizDate.toISOString(), exportedAt: o.sourceExportedAt.toISOString() }));

const payload = (env: TestEnv) => ({ tenantId: env.tenantId, storeId: env.storeId, kind: 'ORDER' as const, from: '2026-09-01', to: '2026-09-30', reason: '列名别名修正' });

describe('从原始文件重新解析（003 US6）', () => {
  it('规则修正后重新解析：原本格式不符的批次成功，结果与用新规则重新上传同一批文件一致；只发一次 rebuild.requested', async () => {
    const env = await orderEnv();
    expect(await upload(env, F1)).toBe('SUCCEEDED');
    expect(await upload(env, F3)).toBe('SUCCEEDED');
    expect(await upload(env, F2)).toBe('FORMAT_MISMATCH');
    const publishedBefore = env.published.length;

    env.deps.registry.registerSpec(SPEC_V2);
    // 009：子批次沿用原批次的店铺类型（这里直接给原批次标一个类型，规格查找会回落到不带店铺类型的那份）
    await env.deps.db.ingestBatch.updateMany({ where: { tenantId: env.tenantId }, data: { shopType: 'X' } });
    const r = await reparse(env.deps, payload(env));
    expect(r.batches).toBe(3);

    // 对照组：新规则下按任意顺序上传同一批文件
    const ref = await orderEnv(SPEC_V2);
    for (const f of [F2, F3, F1]) expect(await upload(ref, f)).toBe('SUCCEEDED');
    expect(await orders(env)).toEqual(await orders(ref));
    expect((await orders(env)).map((o) => [o.orderNo, o.rawStatus])).toEqual([
      ['O1', '已签收'],
      ['O2', '已发货'],
      ['O3', '待发货'],
    ]);

    const after = env.published.slice(publishedBefore);
    expect(after.map((p) => p.type)).toEqual(['rebuild.requested']);
    expect(after[0]?.payload).toEqual({
      tenantId: env.tenantId,
      storeId: env.storeId,
      dateFrom: '2026-09-01',
      dateTo: '2026-09-30',
      reason: 'reparse:ORDER:test.order-full@2',
    });

    const children = await env.deps.db.ingestBatch.findMany({ where: { tenantId: env.tenantId, triggeredBy: 'REPARSE' }, orderBy: { exportedAt: 'asc' } });
    expect(children.map((c) => [c.status, c.ruleVersion])).toEqual([
      ['SUCCEEDED', 'test.order-full@2'],
      ['SUCCEEDED', 'test.order-full@2'],
      ['SUCCEEDED', 'test.order-full@2'],
    ]);
    expect(children.every((c) => c.parentBatchId !== null && c.eventEmittedAt === null && c.shopType === 'X')).toBe(true);
    expect(await env.deps.redis.exists(reparsingKey(env.storeId, 'ORDER'))).toBe(0);

    // 再次重新解析只选插件批次，不会把子批次也重放一遍
    expect((await reparse(env.deps, payload(env))).batches).toBe(3);
  });

  it('只选覆盖日期与范围有交集的批次', async () => {
    const env = await orderEnv();
    await upload(env, F1); // 覆盖 09-19
    expect((await reparse(env.deps, { ...payload(env), from: '2026-09-20', to: '2026-09-30' })).batches).toBe(0);
    expect((await reparse(env.deps, { ...payload(env), from: '2026-09-19', to: '2026-09-19' })).batches).toBe(1);
  });

  it('重新解析进行中：同店同类报表的处理任务延后；锁被占用时重新解析本身延后', async () => {
    const env = await orderEnv();
    const lock = await tryLock(env.deps.redis, ingestLockKey(env.storeId, 'ORDER'), 10_000);
    await expect(reparse(env.deps, payload(env))).rejects.toBeInstanceOf(RetryLaterError);
    await lock?.release();

    await env.deps.redis.set(reparsingKey(env.storeId, 'ORDER'), '1', 'EX', 60);
    const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(F1));
    await expect(processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).rejects.toBeInstanceOf(RetryLaterError);
    await env.deps.redis.del(reparsingKey(env.storeId, 'ORDER'));
    expect(await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).toBe('SUCCEEDED');
  });

  it('运营方接口：按 storeId 反查租户、写审计、入队；未知店铺 404；请求体带 tenantId 被拒绝', async () => {
    const env = await orderEnv();
    const body = { storeId: env.storeId, kind: 'ORDER', from: '2026-09-01', to: '2026-09-30', reason: '列名修正' };
    const res = await requestReparse(env.deps, 'dev-admin', body);
    expect(res.reparseJobId).toBe(`reparse|${env.storeId}|ORDER`);
    expect(env.enqueued.at(-1)).toMatchObject({ name: 'ingest.reparse', data: { tenantId: env.tenantId, storeId: env.storeId, kind: 'ORDER' } });
    const audit = await env.deps.db.auditLog.findMany({ where: { tenantId: env.tenantId, action: 'operator.reparse' } });
    expect(audit.map((a) => [a.actorType, a.actorId, a.targetId, a.reason])).toEqual([['OPERATOR', 'dev-admin', env.storeId, '列名修正']]);

    await expect(requestReparse(env.deps, 'dev-admin', { ...body, storeId: 'no-such-store' })).rejects.toMatchObject({ status: 404 });
    await expect(requestReparse(env.deps, 'dev-admin', { ...body, tenantId: 'other' })).rejects.toMatchObject({ status: 400 });
    await expect(requestReparse(env.deps, 'dev-admin', { ...body, from: '2026-10-01' })).rejects.toMatchObject({ status: 400 });
  });
});
