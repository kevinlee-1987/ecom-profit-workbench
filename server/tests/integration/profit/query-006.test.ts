import { afterAll, describe, expect, it } from 'vitest';
import { onIngestCompleted } from '../../../src/profit/jobs/events.js';
import { breakeven, loadRunSnapshot, orders, orderTrace, products, productSkus, storesOverview, summary } from '../../../src/profit/services/profit-query.service.js';
import { D } from '../../../src/shared/decimal.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, drain, ingestEvent, makeProfitEnv, seedCost, seedOrders, seedSellerFee, type ProfitEnv } from './helpers.js';

afterAll(closeShared);

const D1 = '2026-09-10';
const D2 = '2026-09-11';

/** 两家店：店 0 有 P1（两个 SKU）和缺成本的 P2；店 1 也有 P1 */
async function seeded(): Promise<ProfitEnv> {
  const env = await makeProfitEnv();
  const [s0, s1] = env.stores;
  for (const s of env.stores) await seedSellerFee(env, '2', '1', '1', s);
  await seedCost(env, 'SKU_ID', 'K1', '40', '1970-01-01', s0);
  await seedCost(env, 'SKU_ID', 'K2', '20', '1970-01-01', s0);
  await seedCost(env, 'SKU_ID', 'K1', '30', '1970-01-01', s1);
  await seedOrders(env, [
    { orderNo: 'O1', date: D1, skuId: 'K1', merchantCode: 'CUP-01', income: '100' },
    { orderNo: 'O2', date: D2, skuId: 'K2', income: '50' },
    { orderNo: 'O3', date: D1, productId: 'P2', skuId: 'K9', income: '30' },
    { orderNo: 'O4', date: D1, skuId: 'K1', income: '80', storeId: s1 },
  ]);
  await env.deps.db.skuCatalog.createMany({
    data: [
      { tenantId: env.tenantId, storeId: s0, productId: 'P1', skuId: 'K1', merchantCode: 'CUP-01', productName: '保温杯', skuSpec: '红色', firstSeenAt: new Date(), lastSeenAt: new Date() },
      { tenantId: env.tenantId, storeId: s0, productId: 'P1', skuId: 'K2', merchantCode: null, productName: '保温杯', skuSpec: '蓝色', firstSeenAt: new Date(), lastSeenAt: new Date() },
    ],
  });
  for (const s of env.stores) await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1, D2, s), `e-${s}`);
  await drain(env);
  return env;
}

describe('利润查询为 006 看板的扩充（005 T083、T086、T087）', () => {
  it('products 按「店铺 + 商品」分行，带商品名称；跨页汇总；q 按名称、商品 ID、商家编码搜索；SKU 汇总等于商品合计', async () => {
    const env = await seeded();
    const [s0, s1] = env.stores;
    const p = await products(env.deps, env.scope, { from: D1, to: D2, sort: 'combinedProfit', order: 'asc' });
    expect(p.items.map((i) => [i.storeId, i.productId, i.productName])).toEqual(
      [...p.items].sort((a, b) => D(a.combinedProfit).comparedTo(D(b.combinedProfit))).map((i) => [i.storeId, i.productId, i.productName]),
    );
    expect(p.items.map((i) => `${i.storeId}|${i.productId}`).sort()).toEqual([`${s0}|P1`, `${s1}|P1`].sort());
    expect(p.costMissingItems.map((i) => [i.storeId, i.productId])).toEqual([[s0, 'P2']]);
    // 跨页汇总：分页后仍按全部参与排行的商品统计（不含缺成本分组）
    const one = await products(env.deps, env.scope, { from: D1, to: D2, sort: 'combinedProfit', order: 'asc', pageSize: 1 });
    const loss = p.items.filter((i) => i.isLoss);
    expect(one.items).toHaveLength(1);
    expect(one.summary).toEqual({
      productCount: 2,
      lossCount: loss.length,
      lossProfit: loss.reduce((a, i) => a.plus(i.combinedProfit), D(0)).toFixed(4),
      lossIncome: loss.reduce((a, i) => a.plus(i.income), D(0)).toFixed(4),
      lossMargin: loss.length === 1 ? loss[0]?.margin : loss.length === 0 ? null : expect.any(String),
    });

    for (const q of ['保温', 'p1', 'CUP-0']) {
      const r = await products(env.deps, env.scope, { from: D1, to: D2, q });
      expect({ q, rows: r.items.map((i) => i.storeId) }).toEqual({ q, rows: q === 'p1' ? expect.arrayContaining([s0, s1]) : [s0] });
    }

    const row = p.items.find((i) => i.storeId === s0 && i.productId === 'P1');
    const skus = await productSkus(env.deps, env.scope, { storeId: s0, productId: 'P1', from: D1, to: D2 });
    expect(skus.productName).toBe('保温杯');
    expect(skus.items.map((s) => [s.skuId, s.skuSpec])).toEqual([['K1', '红色'], ['K2', '蓝色']]);
    const sum = (k: 'income' | 'combinedProfit' | 'estimatedProfit') => skus.items.reduce((a, s) => a.plus(s[k]), D(0)).toFixed(4);
    expect([sum('income'), sum('combinedProfit'), sum('estimatedProfit')]).toEqual([row?.income, row?.combinedProfit, row?.estimatedProfit]);

    const k2 = await orders(env.deps, env.scope, { storeId: s0, from: D1, to: D2, productId: 'P1', skuId: 'K2' });
    expect(k2.items.map((o) => o.orderNo)).toEqual(['O2']);
  });

  it('summary 合计含综合利润、结算占比、推广费待更新单数；多店汇总每店一行，利润率用合计重新相除', async () => {
    const env = await seeded();
    const s = await summary(env.deps, env.scope, { from: D1, to: D2 });
    expect(s.totals).toMatchObject({ orderCount: 4, settledOrderCount: 0, promoPendingOrderCount: 4, income: '260.0000' });
    expect(s.series.reduce((a, b) => a.plus(b.combinedProfit), D(0)).toFixed(4)).toBe(s.totals.combinedProfit);

    const o = await storesOverview(env.deps, env.scope, { from: D1, to: D2 });
    expect(o.rows).toHaveLength(2);
    expect(o.rows.reduce((a, r) => a.plus(r.combinedProfit), D(0)).toFixed(4)).toBe(o.totals.combinedProfit);
    // 合计的利润率 = 合计综合利润 ÷ 合计计入利润的成交额（230，不含缺成本的 30），不是各店利润率的平均
    expect(o.totals.margin).toBe(D(o.totals.combinedProfit).div('230').toFixed(8));
    expect(o.totals.lossPlanCount).toBe(0);
  });

  it('RunSnapshot：传入快照后，即使两次查询之间切换了 activeRunId，结果仍来自快照中的 run', async () => {
    const env = await seeded();
    const [s0] = env.stores;
    const runs = await loadRunSnapshot(env.deps, env.scope);
    const before = await summary(env.deps, env.scope, { from: D1, to: D2 }, { runs });
    const state = await env.deps.db.storeProfitState.findFirstOrThrow({ where: { tenantId: env.tenantId, storeId: s0 } });
    await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId, storeId: s0 }, data: { activeRunId: 'switched-run' } });
    try {
      expect((await summary(env.deps, env.scope, { from: D1, to: D2 }, { runs })).totals).toEqual(before.totals);
      expect((await summary(env.deps, env.scope, { from: D1, to: D2 })).totals.combinedProfit).not.toBe(before.totals.combinedProfit);
    } finally {
      await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId, storeId: s0 }, data: { activeRunId: state.activeRunId } });
    }
    await expect(summary(env.deps, env.scope, { storeIds: ['not-mine'], from: D1, to: D2 }, { runs })).rejects.toMatchObject({ status: 404 });
  });

  it('按套餐可查看范围截取：from 早于 visibleFrom 时截取并返回 clampedFrom；保本 ROI 统计期不能超过可查看天数', async () => {
    const env = await seeded();
    const visible = { visibleFrom: D2, visibleDays: 7 };
    const s = await summary(env.deps, env.scope, { from: D1, to: D2 }, { visible });
    expect(s).toMatchObject({ clampedFrom: true, from: D2, visibleFrom: D2 });
    expect(s.series.map((x) => x.bucket)).toEqual([D2]);
    const p = await products(env.deps, env.scope, { from: D1, to: D2 }, { visible });
    expect(p.items.map((i) => i.orderCount)).toEqual([1]); // 只剩 D2 的 O2
    await expect(breakeven(env.deps, env.scope, { window: 14 }, { visible })).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    expect((await breakeven(env.deps, env.scope, { window: 7 }, { visible })).visibleFrom).toBe(D2);
    await expect(summary(env.deps, env.scope, { from: D2, to: D1 })).rejects.toMatchObject({ status: 400 });
  });

  it('订单追溯按 (storeId, 平台订单号) 查询：费用来源和状态历史；其他店铺、其他租户、超出可查看范围一律 404', async () => {
    const env = await seeded();
    const [s0, s1] = env.stores;
    const t = await orderTrace(env.deps, env.scope, { storeId: s0, orderNo: 'O1' });
    expect(t.order).toMatchObject({ orderNo: 'O1', productId: 'P1', skuId: 'K1', merchantCode: 'CUP-01' });
    expect(t.profit?.components.find((c) => c.feeKind === 'GOODS_COST')).toMatchObject({ amount: '-40.0000', source: 'COST_TABLE' });
    expect(t.events.map((e) => e.toStatus)).toEqual(['ESTIMATED']);
    await expect(orderTrace(env.deps, env.scope, { storeId: s1, orderNo: 'O1' })).rejects.toMatchObject({ status: 404 });
    const other = await makeProfitEnv();
    await expect(orderTrace(other.deps, tenantScope(other.tenantId), { storeId: s0, orderNo: 'O1' })).rejects.toMatchObject({ status: 404 });
    // 超出套餐可查看范围的订单按不存在处理：免费版不能逐笔查到更早的利润明细
    const visible = { visibleFrom: D2, visibleDays: 7 };
    await expect(orderTrace(env.deps, env.scope, { storeId: s0, orderNo: 'O1' }, { visible })).rejects.toMatchObject({ status: 404 });
    expect((await orderTrace(env.deps, env.scope, { storeId: s0, orderNo: 'O2' }, { visible })).order.orderNo).toBe('O2');
  });
});
