import { afterAll, describe, expect, it } from 'vitest';
import { openDashboard } from '../../../src/dashboard/access.js';
import { collectAlerts } from '../../../src/dashboard/services/alerts.service.js';
import { getBreakevenView } from '../../../src/dashboard/services/breakeven-view.js';
import { exportView } from '../../../src/dashboard/services/export.js';
import { getFunnelView } from '../../../src/dashboard/services/funnel.js';
import { getOverviewView } from '../../../src/dashboard/services/overview-view.js';
import { getProductRank } from '../../../src/dashboard/services/product-rank.js';
import { getStoresOverview } from '../../../src/dashboard/services/stores-overview.js';
import { D } from '../../../src/shared/decimal.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, seedCatalog, seedDaily, seedPlans, seedProductBreakeven, seedSellerFee, seedSync, type DashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

const NOW = new Date('2026-09-27T04:00:00Z');
const RANGE = { from: '2026-09-20', to: '2026-09-26' };
const open = (env: DashEnv, view: Parameters<typeof openDashboard>[3]['view'], params: Record<string, string> = {}, role = env.who.role) =>
  openDashboard(env.deps, { ...env.who, role }, { ...RANGE, ...params }, { view, now: NOW });

describe('保本 ROI 看板（006 US1）', () => {
  it('亏钱计划 = LOSS + SPEND_NO_SALES，默认按估算亏损降序，可按每 100 元亏损排序；数值与 005 逐字段相等；统计期切换', async () => {
    const env = await makeDashEnv(1);
    const s = env.stores[0] as string;
    await seedPlans(env, [
      { storeId: s, planId: 'PL1', spend: '1000', gmv: '3000', actualRoi: '3', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '250', lossPer100: '25', suggestedMinRoi: '4.00' },
      { storeId: s, planId: 'PL2', spend: '100', gmv: '0', verdict: 'SPEND_NO_SALES', estimatedLoss: '100', lossPer100: '100' },
      { storeId: s, planId: 'PL3', spend: '0', gmv: '0', verdict: 'NO_SPEND' },
      { storeId: s, planId: 'PL4', spend: '100', gmv: '800', actualRoi: '8', breakevenRoi: '4', verdict: 'PROFIT' },
      { storeId: s, planId: 'PL5', spend: '200', gmv: '400', actualRoi: '2', verdict: 'LOSS', estimatedLoss: '50', lossPer100: '50', lossWithoutPromo: true },
      { storeId: s, planId: 'PL1', window: 30, spend: '5000', gmv: '20000', actualRoi: '4', breakevenRoi: '4', verdict: 'NEAR_BREAKEVEN' },
    ]);
    await seedProductBreakeven(env, [{ storeId: s, productId: 'P1', flag: 'INSUFFICIENT_DATA', effectiveWindowDays: 30 }]);
    await env.deps.db.promoRealtimeSnapshot.createMany({
      data: [
        { tenantId: env.tenantId, storeId: s, planId: 'PL1', bizDate: new Date('2026-09-27T00:00:00Z'), planName: '计划PL1', planType: 'SEARCH', spend: '120', gmv: '300', capturedAt: new Date('2026-09-27T03:00:00Z') },
        { tenantId: env.tenantId, storeId: s, planId: 'PL2', bizDate: new Date('2026-09-26T00:00:00Z'), planName: '计划PL2', planType: 'SEARCH', spend: '9', gmv: '0', capturedAt: new Date('2026-09-26T03:00:00Z') },
      ],
    });

    const v = await getBreakevenView(env.deps, await open(env, 'breakeven'));
    expect(v.lossPlans.map((p) => p.planId)).toEqual(['PL1', 'PL2', 'PL5']);
    expect(v.lossPlans[0]).toMatchObject({ actualRoi: '3.00000000', breakevenRoi: '4.00000000', estimatedLoss: '250.0000', lossPer100: '25.0000', suggestedMinRoi: '4', storeName: '店铺1' });
    expect(v.lossPlans[0]?.realtime).toMatchObject({ spend: '120.0000', gmv: '300.0000' });
    expect(v.lossPlans[1]?.realtime).toBeNull(); // 昨天的快照不附加
    expect(v.lossPlans[2]).toMatchObject({ lossWithoutPromo: true, breakevenRoi: null, suggestedMinRoi: null });
    expect(v.products[0]).toMatchObject({ productId: 'P1', effectiveWindowDays: 30, flag: 'INSUFFICIENT_DATA' });

    expect((await getBreakevenView(env.deps, await open(env, 'breakeven', { sort: 'lossPer100' }))).lossPlans.map((p) => p.planId)).toEqual(['PL2', 'PL5', 'PL1']);
    const w30 = await getBreakevenView(env.deps, await open(env, 'breakeven', { window: '30' }));
    expect(w30.plans.map((p) => [p.planId, p.verdict])).toEqual([['PL1', 'NEAR_BREAKEVEN']]);
    expect(w30.lossPlans).toEqual([]);
  });
});

describe('利润总览（006 US2）', () => {
  it('按日 / 周 / 月合计相等；综合利润为主数字；推广费待更新单数；店铺层面行计入合计；按结算日读另一套行', async () => {
    const env = await makeDashEnv(2);
    const [s1, s2] = env.stores as [string, string];
    await seedDaily(env, [
      { storeId: s1, date: '2026-09-21', income: '100', estimatedProfit: '20', actualProfit: '0', combinedProfit: '20', promoPendingCount: 1, byFeeKind: { GOODS_COST: { estimated: '-60', actual: '0', combined: '-60' } } },
      { storeId: s1, date: '2026-09-24', income: '200', estimatedProfit: '50', actualProfit: '45', combinedProfit: '45', settledOrderCount: 1, settledIncome: '200' },
      { storeId: s2, date: '2026-09-26', income: '50', estimatedProfit: '-10', combinedProfit: '-10', promoPendingCount: 2 },
      { storeId: s2, date: '2026-09-26', productId: null, income: '0', costedIncome: '0', orderCount: 0, estimatedProfit: '-5', actualProfit: '-5', combinedProfit: '-5' },
      { storeId: s1, date: '2026-09-25', basis: 'SETTLEMENT_DATE', income: '200', actualProfit: '45', combinedProfit: '45', settledOrderCount: 1, settledIncome: '200' },
    ]);
    const day = await getOverviewView(env.deps, await open(env, 'overview'));
    expect(day.totals).toMatchObject({ income: '350.0000', combinedProfit: '50.0000', estimatedProfit: '55.0000', orderCount: 3, settledIncome: '200.0000' });
    expect(day.totals.settledIncomeRatio).toBe(D(200).div(350).toFixed(8));
    expect(day.promoPendingOrderCount).toBe(3);
    expect(day.series.map((x) => x.bucket)).toEqual(['2026-09-21', '2026-09-24', '2026-09-26']);
    for (const granularity of ['week', 'month']) {
      const g = await getOverviewView(env.deps, await open(env, 'overview', { granularity }));
      expect(g.totals).toEqual(day.totals);
    }
    expect((await getOverviewView(env.deps, await open(env, 'overview', { granularity: 'week' }))).series.map((x) => x.bucket)).toEqual(['2026-09-21']); // 2026-09-21 是周一
    const settle = await getOverviewView(env.deps, await open(env, 'overview', { basis: 'SETTLEMENT_DATE' }));
    expect(settle.totals).toMatchObject({ income: '200.0000', combinedProfit: '45.0000' });

    const file = await exportView(env.deps, await open(env, 'overview'), 'overview');
    expect(file.fileName).toBe('利润总览_全部店铺_2026-09-20_2026-09-26.xlsx');
    expect(file.body.length).toBeGreaterThan(1000);
  });
});

describe('数据可信度提示（006 US3）', () => {
  it('同步超时、面单包材未设置、覆盖率不足、重算中按店铺给出；VIEWER 的 canWrite 为 false', async () => {
    const env = await makeDashEnv(2);
    const [s1, s2] = env.stores as [string, string];
    const h = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
    await seedSync(env, s1, [
      { kind: 'ORDER', lastSuccessAt: h(25), lastFailure: { errorCode: 'LOGIN_EXPIRED' } },
      { kind: 'BILL', lastSuccessAt: h(1) },
      { kind: 'PROMO', lastSuccessAt: h(1) },
      { kind: 'PRODUCT', lastSuccessAt: h(1) },
    ]);
    await seedSync(env, s2, (['ORDER', 'BILL', 'PROMO', 'PRODUCT'] as const).map((kind) => ({ kind, lastSuccessAt: h(2) })));
    await seedSellerFee(env, s2);
    await seedDaily(env, [{ storeId: s1, date: '2026-09-22', income: '1000', costedIncome: '900' }]);
    await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId, storeId: s2 }, data: { rebuildingRunId: 'r2' } });

    const a = await collectAlerts(env.deps, await open(env, 'alerts'));
    const byId = new Map(a.stores.map((x) => [x.storeId, x]));
    expect(byId.get(s1)).toMatchObject({ sellerFeeMissing: true, rebuilding: false, syncStale: [{ kind: 'ORDER', lastSuccessAt: h(25).toISOString(), lastFailure: { errorCode: 'LOGIN_EXPIRED' } }] });
    expect(byId.get(s2)).toMatchObject({ sellerFeeMissing: false, rebuilding: true, syncStale: [] });
    expect(a.costCoverage).toMatchObject({ ratio: '0.90000000', belowThreshold: true });
    expect(a.dataUpdatedAt).toBe(h(25).toISOString());
    expect((await collectAlerts(env.deps, await open(env, 'alerts', {}, 'VIEWER'))).canWrite).toEqual({ cost: false, sellerFee: false, plan: false });
  });
});

describe('SKU 利润排行（006 US4）', () => {
  it('按综合利润升序，亏损在前；全部缺成本的商品单独一组；按商品名称搜索；利润率 = 综合利润 ÷ 计入利润的成交额', async () => {
    const env = await makeDashEnv(1);
    const s = env.stores[0] as string;
    await seedCatalog(env, s, 'P1', '保温杯');
    await seedCatalog(env, s, 'P2', '雨伞');
    await seedDaily(env, [
      { storeId: s, date: '2026-09-22', productId: 'P1', income: '100', combinedProfit: '30' },
      { storeId: s, date: '2026-09-22', productId: 'P2', income: '100', combinedProfit: '-20' },
      { storeId: s, date: '2026-09-22', productId: 'P3', income: '40', costedIncome: '0', orderCount: 2, costMissingCount: 2, combinedProfit: '0' },
    ]);
    const r = await getProductRank(env.deps, await open(env, 'products', { sort: 'combinedProfit', order: 'asc' }));
    expect(r.rows.map((x) => [x.productId, x.isLoss, x.margin])).toEqual([
      ['P2', true, '-0.20000000'],
      ['P1', false, '0.30000000'],
    ]);
    expect(r.costMissing.map((x) => x.productId)).toEqual(['P3']);
    expect((await getProductRank(env.deps, await open(env, 'products', { q: '雨' }))).rows.map((x) => x.productName)).toEqual(['雨伞']);
    const file = await exportView(env.deps, await open(env, 'products'), 'products');
    expect(file.fileName).toBe('SKU利润排行_全部店铺_2026-09-20_2026-09-26.xlsx');
  });
});

describe('多店汇总（006 US5）', () => {
  it('合计等于各店之和，利润率用合计重新相除；亏钱计划数；暂停同步的店铺照常返回并标注', async () => {
    const env = await makeDashEnv(3);
    const [s1, s2, s3] = env.stores as [string, string, string];
    await seedDaily(env, [
      { storeId: s1, date: '2026-09-22', income: '1000', combinedProfit: '100' },
      { storeId: s2, date: '2026-09-22', income: '10', combinedProfit: '0' },
      { storeId: s3, date: '2026-09-22', income: '90', combinedProfit: '-30' },
    ]);
    await seedPlans(env, [
      { storeId: s1, planId: 'A', spend: '1', gmv: '0', verdict: 'SPEND_NO_SALES' },
      { storeId: s1, planId: 'B', spend: '1', gmv: '1', verdict: 'LOSS' },
      { storeId: s2, planId: 'C', spend: '1', gmv: '9', verdict: 'PROFIT' },
    ]);
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId, id: s3 }, data: { syncEnabled: false } });
    const v = await getStoresOverview(env.deps, await open(env, 'stores'));
    expect(v.rows.map((r) => [r.storeName, r.combinedProfit, r.lossPlanCount, r.syncPaused])).toEqual([
      ['店铺1', '100.0000', 2, false],
      ['店铺2', '0.0000', 0, false],
      ['店铺3', '-30.0000', 0, true],
    ]);
    expect(v.totals).toMatchObject({ income: '1100.0000', combinedProfit: '70.0000', margin: D(70).div(1100).toFixed(8), lossPlanCount: 2 });
    const byIncome = await getStoresOverview(env.deps, await open(env, 'stores', { sort: 'income', order: 'asc' }));
    expect(byIncome.rows.map((r) => r.storeName)).toEqual(['店铺2', '店铺3', '店铺1']);
  });
});

describe('商品漏斗（006 US6）', () => {
  it('访客 1000、下单 60、支付 50、退款 5 单；有利润没有商品日数据时漏斗为空；访客为 0 时转化率为空', async () => {
    const env = await makeDashEnv(1);
    const s = env.stores[0] as string;
    await seedDaily(env, [
      { storeId: s, date: '2026-09-22', productId: 'P1', orderCount: 50, income: '5000', combinedProfit: '800' },
      { storeId: s, date: '2026-09-22', productId: 'P2', orderCount: 3, income: '300', combinedProfit: '30' },
    ]);
    const pd = (productId: string, visitors: number, orderBuyers: number, paidBuyers: number) => ({
      tenantId: env.tenantId, storeId: s, platform: 'PDD', productId, bizDate: new Date('2026-09-22T00:00:00Z'), visitors, orderBuyers, paidBuyers, paidUnits: paidBuyers, paidAmount: '5000',
      sourceBatchId: 'b', sourceExportedAt: new Date(), ruleVersion: 'v',
    });
    await env.deps.db.productDaily.createMany({ data: [pd('P1', 1000, 60, 50), pd('P9', 0, 0, 0)] });
    await env.deps.db.order.createMany({
      data: Array.from({ length: 6 }, (_, i) => ({
        tenantId: env.tenantId, storeId: s, platform: 'PDD', orderNo: `R${i}`, orderedAt: new Date('2026-09-22T02:00:00Z'), paidAt: new Date('2026-09-22T02:00:00Z'),
        productId: 'P1', skuId: 'K1', quantity: 1, sellerIncome: '100', province: '浙江省', rawStatus: '已退款', refundType: i < 5 ? ('REFUND_ONLY' as const) : null,
        bizDate: new Date('2026-09-22T00:00:00Z'), sourceBatchId: 'b', sourceExportedAt: new Date(), ruleVersion: 'v',
      })),
    });
    const f = await getFunnelView(env.deps, await open(env, 'funnel'));
    const row = (id: string) => f.rows.find((r) => r.productId === id);
    expect(row('P1')).toMatchObject({ visitors: 1000, orderBuyers: 60, paidBuyers: 50, refundOrders: 5, combinedProfit: '800.0000' });
    expect(D(row('P1')?.orderConv as string).eq('0.06') && D(row('P1')?.payConv as string).eq('0.05') && D(row('P1')?.refundRate as string).eq('0.1')).toBe(true);
    expect(row('P2')).toMatchObject({ visitors: null, orderConv: null, combinedProfit: '30.0000' });
    expect(row('P9')).toMatchObject({ visitors: 0, orderConv: null, payConv: null });
  });
});
