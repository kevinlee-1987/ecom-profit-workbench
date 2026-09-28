import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import * as batches from '../../../src/ingest/repo/batch.repo.js';
import { getBatchErrors } from '../../../src/ingest/services/status.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { orderWriter } from '../../../src/ingest/writers.js';
import { setLogSink } from '../../../src/shared/log.js';
import { storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { orderCsv, orderLine, TEST_ORDER_SPEC } from '../../fixtures/ingest/test-order-spec.js';
import { closeShared, csv, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

let alerts: Array<{ level: string; code: string; storeId?: string; details?: string }> = [];
let restore: () => void = () => undefined;
beforeEach(() => {
  alerts = [];
  restore = setLogSink((line) => {
    const o = JSON.parse(line) as { msg: string; level: string; code: string; storeId?: string; details?: string };
    if (o.msg === 'alert') alerts.push(o);
  });
});
afterEach(() => restore());

async function run(env: TestEnv, content: Buffer) {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(content));
  const status = await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId });
  const batch = await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId);
  return { status, batch, batchId: r.batchId };
}

const testRows = (env: TestEnv) =>
  env.deps.db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM test_rows WHERE tenant_id = ${env.tenantId}`.then((r) => Number(r[0]?.n));
const rawObjects = (env: TestEnv) => env.deps.storage.listKeys(tenantScope(env.tenantId), storePrefix(tenantScope(env.tenantId), env.storeId));
const mine = (env: TestEnv, code: string) => alerts.filter((a) => a.storeId === env.storeId && a.code === code);

/** n 行数据，其中 bad 行金额无法解析 */
const rows = (env: TestEnv, n: number, bad: number) =>
  csv(Array.from({ length: n }, (_, i) => `A${i},P1,${i < bad ? '不是金额' : '10.00'},1,2026-09-19 10:00:00,,${env.platformStoreId}`));

describe('报表格式变化被发现（003 US2）', () => {
  it('缺列 → FORMAT_MISMATCH，0 行写入，原始文件已保存，产生告警', async () => {
    const env = await makeEnv();
    const { status, batch } = await run(env, Buffer.from(['订单编号,商品编号,数量,下单时间', 'A1,P1,1,2026-09-19 10:00:00'].join('\n')));
    expect(status).toBe('FORMAT_MISMATCH');
    expect(batch?.failure).toMatchObject({ code: 'MISSING_COLUMNS', details: { missing: ['amount'] } });
    expect(await testRows(env)).toBe(0);
    expect(await rawObjects(env)).toEqual([batch?.rawObjectKey]);
    expect(mine(env, 'MISSING_COLUMNS')).toHaveLength(1);
    expect(env.published).toEqual([]);
  });

  it('错误行 > 1% → FORMAT_MISMATCH，0 行写入，产生告警；出错行照样可查', async () => {
    const env = await makeEnv();
    const { status, batch, batchId } = await run(env, rows(env, 100, 5));
    expect(status).toBe('FORMAT_MISMATCH');
    expect(batch).toMatchObject({ rowCount: 100, errorCount: 5, failure: { code: 'ROW_ERROR_RATE' } });
    expect(await testRows(env)).toBe(0);
    expect(batch?.rawObjectKey).not.toBeNull();
    expect(mine(env, 'ROW_ERROR_RATE')).toHaveLength(1);
    expect((await getBatchErrors(env.deps, tenantScope(env.tenantId), batchId, 1)).total).toBe(5);
    expect(env.published).toEqual([]);
  });

  it('错误行 ≤ 1% → PARTIAL，其余行正常入库，出错行可以通过 errors 接口查到', async () => {
    const env = await makeEnv();
    const { status, batchId } = await run(env, rows(env, 100, 1));
    expect(status).toBe('PARTIAL');
    expect(await testRows(env)).toBe(99);
    const errs = await getBatchErrors(env.deps, tenantScope(env.tenantId), batchId, 1);
    expect(errs.total).toBe(1);
    expect(errs.items[0]).toMatchObject({ rowNumber: 2, field: 'amount' });
    expect(mine(env, 'ROW_ERROR_RATE')).toHaveLength(0);
    expect(env.published).toHaveLength(1);
  });

  it('未知列 → 正常入库，unknownColumns 有记录，发 info 级告警', async () => {
    const env = await makeEnv();
    const content = Buffer.from(
      ['订单编号,商品编号,金额(元),数量,下单时间,新增列X', 'A1,P1,10,1,2026-09-19 10:00:00,x'].join('\n'),
    );
    const { status, batch } = await run(env, content);
    expect(status).toBe('SUCCEEDED');
    expect(batch?.unknownColumns).toEqual(['新增列X']);
    expect(await testRows(env)).toBe(1);
    expect(mine(env, 'UNKNOWN_COLUMNS').map((a) => a.level)).toEqual(['info']);
  });

  it('未识别的订单状态与退款状态 → 正常入库，合并成一条 UNRECOGNIZED_ENUM 告警', async () => {
    const env = await makeEnv();
    env.deps.registry.registerSpec(TEST_ORDER_SPEC);
    env.deps.registry.registerWriter('ORDER', orderWriter);
    const { status } = await run(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', status: '新状态A' }), orderLine({ no: 'O2', refund: '新状态B' })]));
    expect(status).toBe('SUCCEEDED');
    const a = mine(env, 'UNRECOGNIZED_ENUM');
    expect(a).toHaveLength(1);
    expect(JSON.parse(a[0]?.details ?? '{}')).toEqual({ fields: ['orderStatus', 'refundStatus'], orderStatusRows: 1, refundStatusRows: 1, platform: 'PDD' });
  });
});
