import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { billWriter, promoWriter } from '../../../src/ingest/writers.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { billCsv, promoCsv, TEST_BILL_SPEC, testPromoSpec } from '../../fixtures/ingest/test-bill-promo-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

async function env3(): Promise<TestEnv> {
  const env = await makeEnv();
  env.deps.registry.registerSpec(TEST_BILL_SPEC);
  env.deps.registry.registerSpec({ ...TEST_BILL_SPEC, subKind: 'RECONCILIATION' });
  for (const t of ['FULL_SITE', 'SEARCH', 'SCENE'] as const) env.deps.registry.registerSpec(testPromoSpec(t));
  env.deps.registry.registerWriter('BILL', billWriter);
  env.deps.registry.registerWriter('PROMO', promoWriter);
  return env;
}

async function ingest(env: TestEnv, kind: 'BILL' | 'PROMO', subKind: string, content: Buffer) {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { kind, subKind }), file(content));
  expect(r.httpStatus).toBe(202);
  expect(await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).toBe('SUCCEEDED');
  return r.batchId;
}

const bills = (env: TestEnv) =>
  env.deps.db.billFlow.findMany({ where: { tenantId: env.tenantId, storeId: env.storeId }, orderBy: { flowNo: 'asc' } });
const promos = (env: TestEnv) =>
  env.deps.db.promoDaily.findMany({ where: { tenantId: env.tenantId, storeId: env.storeId }, orderBy: [{ planId: 'asc' }, { productId: 'asc' }] });

describe('资金明细与推广报表入库（003 US3）', () => {
  it('US3-1：逐条金额与原报表一致（收入为正、扣费为负）；US3-3：没有订单号的流水照常保存；事件 kind 为 BILL', async () => {
    const env = await env3();
    await ingest(env, 'BILL', 'FUND_DETAIL', billCsv('2026-09-20 08:00:00', [
      'F1,O1,交易收入,"1,234.50",2026-09-19 10:00:00',
      'F2,O1,技术服务费,-7.41,2026-09-19 10:00:00',
      'F3,,某种店铺级费用,(20.00),2026-09-18 23:59:59',
    ]));
    const rows = await bills(env);
    expect(rows.map((r) => [r.flowNo, r.orderNo, r.amount.toFixed(2), r.rawTypeUnrecognized, r.bizDate.toISOString().slice(0, 10)])).toEqual([
      ['F1', 'O1', '1234.50', false, '2026-09-19'],
      ['F2', 'O1', '-7.41', false, '2026-09-19'],
      ['F3', null, '-20.00', true, '2026-09-18'],
    ]);
    expect(env.published.at(-1)?.payload).toMatchObject({ kind: 'BILL', dateFrom: '2026-09-18', dateTo: '2026-09-19' });
  });

  it('重复上传账单不产生重复流水；更旧的导出不覆盖', async () => {
    const env = await env3();
    await ingest(env, 'BILL', 'RECONCILIATION', billCsv('2026-09-22 08:00:00', ['F1,O1,交易收入,10.00,2026-09-19 10:00:00']));
    await ingest(env, 'BILL', 'FUND_DETAIL', billCsv('2026-09-20 08:00:00', ['F1,O1,交易收入,99.00,2026-09-19 10:00:00']));
    const rows = await bills(env);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.amount.toFixed(2)).toBe('10.00');
  });

  it('US3-2：重叠的推广报表取导出时间较新的那份，与上传顺序无关；planType 取 subKind；事件 kind 为 PROMO', async () => {
    const env = await env3();
    const older = promoCsv('2026-09-20 08:00:00', ['PL1,计划一,P1,2026-09-19,10.00,30.00', 'PL1,计划一,P2,2026-09-19,5.00,0']);
    const newer = promoCsv('2026-09-21 08:00:00', ['PL1,计划一(改名),P1,2026-09-19,12.00,36.00']);
    await ingest(env, 'PROMO', 'SEARCH', newer);
    await ingest(env, 'PROMO', 'SEARCH', older);
    const rows = await promos(env);
    expect(rows.map((r) => [r.planId, r.planName, r.planType, r.productId, r.spend.toFixed(2), r.gmv.toFixed(2)])).toEqual([
      ['PL1', '计划一(改名)', 'SEARCH', 'P1', '12.00', '36.00'],
      ['PL1', '计划一', 'SEARCH', 'P2', '5.00', '0.00'],
    ]);
    // 第二次上传只有 P2 这一行真正写入，日期仍是 09-19
    expect(env.published.at(-1)?.payload).toMatchObject({ kind: 'PROMO', dateFrom: '2026-09-19', dateTo: '2026-09-19' });
  });

  it('跨租户：账单与推广写入器不会覆盖其他租户同店铺号的记录', async () => {
    const env = await env3();
    const meta = { platform: 'PDD', sourceBatchId: 'x', sourceExportedAt: new Date('2020-01-01'), ruleVersion: 'x' };
    await env.deps.db.billFlow.create({
      data: { tenantId: 'someone-else', storeId: env.storeId, flowNo: 'F1', rawType: 'x', amount: '1', occurredAt: new Date(), bizDate: new Date('2026-09-19'), ...meta },
    });
    await env.deps.db.promoDaily.create({
      data: { tenantId: 'someone-else', storeId: env.storeId, planId: 'PL1', planName: 'x', planType: 'SEARCH', productId: 'P1', bizDate: new Date('2026-09-19'), spend: '1', gmv: '1', ...meta },
    });
    await ingest(env, 'BILL', 'FUND_DETAIL', billCsv('2026-09-20 08:00:00', ['F1,O1,交易收入,99.00,2026-09-19 10:00:00']));
    await ingest(env, 'PROMO', 'SEARCH', promoCsv('2026-09-20 08:00:00', ['PL1,计划一,P1,2026-09-19,99.00,99.00']));
    expect((await env.deps.db.billFlow.findFirst({ where: { tenantId: 'someone-else', storeId: env.storeId } }))?.amount.toFixed(0)).toBe('1');
    expect((await env.deps.db.promoDaily.findFirst({ where: { tenantId: 'someone-else', storeId: env.storeId } }))?.spend.toFixed(0)).toBe('1');
    expect(await bills(env)).toHaveLength(0);
    expect(await promos(env)).toHaveLength(0);
  });
});
