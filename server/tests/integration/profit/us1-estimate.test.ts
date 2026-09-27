import { afterAll, describe, expect, it } from 'vitest';
import { profitMissingCostProvider } from '../../../src/profit/factory.js';
import { onIngestCompleted } from '../../../src/profit/jobs/events.js';
import { missingCostSkus, orders, products, summary } from '../../../src/profit/services/profit-query.service.js';
import { closeShared, daily, drain, ingestEvent, makeProfitEnv, profits, seedCost, seedOrders, seedPromo, seedSellerFee, type ProfitEnv } from './helpers.js';

afterAll(closeShared);

const D1 = '2026-09-10';

/** 3 笔订单：P1 两笔有成本（K1 成本 40），P2 一笔缺成本；面单 2、包材 1、技术服务费 0.6%（占位默认值） */
async function seed(env: ProfitEnv) {
  await seedSellerFee(env);
  await seedCost(env, 'SKU_ID', 'K1', '40');
  await seedOrders(env, [
    { orderNo: 'O1', date: D1, income: '100' },
    { orderNo: 'O2', date: D1, income: '50' },
    { orderNo: 'O3', date: D1, productId: 'P2', skuId: 'K2', income: '30' },
  ]);
}

const view = (list: Awaited<ReturnType<typeof profits>>) =>
  list.map((p) => [p.orderNo, p.status, p.costMissing, p.promoPending, p.estimatedProfit.toFixed(2), p.calcVersion]);

describe('订单预估利润（005 US1 接入）', () => {
  it('订单入库事件 → 每笔已支付订单都有预估利润和费用拆解；缺成本订单标记出来；推广报表未同步时 promoPending', async () => {
    const env = await makeProfitEnv();
    await seed(env);
    const started = Date.now();
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1), 'e1');
    await drain(env);
    const freshnessMs = Date.now() - started;
    console.log(`profit.freshness_ms=${freshnessMs}`);
    expect(freshnessMs).toBeLessThan(60_000); // SC-003 的测试环境代理指标

    const list = await profits(env);
    expect(view(list)).toEqual([
      ['O1', 'ESTIMATED', false, true, '56.40', 1],
      ['O2', 'ESTIMATED', false, true, '6.70', 1],
      ['O3', 'ESTIMATED', true, true, '26.82', 1],
    ]);
    const o1 = list[0];
    expect(o1?.components.map((c) => [c.feeKind, c.amount.toFixed(2), c.source]).sort()).toEqual([
      ['GOODS_COST', '-40.00', 'COST_TABLE'],
      ['INCOME', '100.00', 'ORDER'],
      ['PACKAGING', '-1.00', 'SELLER_CONFIG'],
      ['REFUND_LOSS_EST', '0.00', 'HISTORICAL_RATE'],
      ['SHIPPING_INSURANCE', '0.00', 'FEE_RULE'],
      ['COMMISSION', '0.00', 'FEE_RULE'],
      ['TECH_SERVICE', '-0.60', 'FEE_RULE'],
      ['WAYBILL', '-2.00', 'SELLER_CONFIG'],
    ].sort());

    const rows = await daily(env);
    expect(rows.map((r) => [r.productId, r.orderCount, r.costMissingCount, r.income.toFixed(2), r.estimatedProfit.toFixed(2), r.combinedProfit.toFixed(2), r.promoPendingCount])).toEqual([
      ['P1', 2, 0, '150.00', '63.10', '63.10', 2],
      ['P2', 1, 1, '30.00', '0.00', '0.00', 1],
    ]);
  });

  it('推广报表同步后：按收入比例分摊到订单，清除所有订单的 promoPending（含当天没推广的商品）；没有订单的推广费进店铺级行', async () => {
    const env = await makeProfitEnv();
    await seed(env);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1), 'e1');
    await drain(env);
    await seedPromo(env, [D1], [
      { productId: 'P1', date: D1, spend: '30', gmv: '150' },
      { productId: 'P9', date: D1, spend: '5' },
    ]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'PROMO', D1), 'e2');
    await drain(env);

    expect(view(await profits(env))).toEqual([
      ['O1', 'ESTIMATED', false, false, '36.40', 2],
      ['O2', 'ESTIMATED', false, false, '-3.30', 2],
      ['O3', 'ESTIMATED', true, false, '26.82', 2],
    ]);
    const rows = await daily(env);
    expect(rows.map((r) => [r.productId, r.estimatedProfit.toFixed(2), r.promoPendingCount])).toEqual([
      ['P1', '33.10', 0],
      ['P2', '0.00', 0],
      [null, '-5.00', 0],
    ]);
    expect((rows[2]?.byFeeKind as Record<string, { estimated: string }>)['PROMO']?.estimated).toBe('-5.0000');

    const s = await summary(env.deps, env.scope, { storeIds: [env.stores[0]], from: D1, to: D1 });
    expect(s).toMatchObject({ rebuilding: false, costCoverage: '0.83333333', unallocatedPromoTotal: '5.0000' });
    expect(s.series).toMatchObject([{ bucket: D1, orderCount: 3, income: '180.0000', estimatedProfit: '28.1000' }]);
    expect(s.missingCostProducts).toMatchObject([{ storeId: env.stores[0], productId: 'P2', skuId: 'K2', merchantCode: null, orderCount: 1, income: '30.0000' }]);
  });

  it('FR-022：同一份订单报表的事件处理两次，合计不变，订单 calcVersion 不增加', async () => {
    const env = await makeProfitEnv();
    await seed(env);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1), 'e1');
    await drain(env);
    const before = await daily(env);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1), 'e1-again');
    await drain(env);
    expect((await daily(env)).map((r) => [r.productId, r.estimatedProfit.toFixed(4)])).toEqual(before.map((r) => [r.productId, r.estimatedProfit.toFixed(4)]));
    expect((await profits(env)).map((p) => p.calcVersion)).toEqual([1, 1, 1]);
  });

  it('查询：商品排行、订单明细带费用来源；缺成本 SKU 清单供 004 使用', async () => {
    const env = await makeProfitEnv();
    await seed(env);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1), 'e1');
    await drain(env);
    const p = await products(env.deps, env.scope, { storeIds: [env.stores[0]], from: D1, to: D1 });
    expect(p.items.map((i) => [i.productId, i.combinedProfit, i.margin, i.isLoss])).toEqual([['P1', '63.1000', '0.42066667', false]]);
    // 全部订单缺成本的商品不参与排序，单独一组（006 US4 场景 4）
    expect(p.costMissingItems.map((i) => [i.productId, i.costMissing, i.income])).toEqual([['P2', true, '30.0000']]);
    const o = await orders(env.deps, env.scope, { storeId: env.stores[0], from: D1, to: D1, costMissing: true });
    expect(o.items.map((i) => i.orderNo)).toEqual(['O3']);
    expect(o.items[0]?.components.find((c) => c.feeKind === 'TECH_SERVICE')?.params).toMatchObject({ origin: 'DEFAULT', calibrated: 'false' });

    const missing = await missingCostSkus(env.deps, env.scope, env.stores[0]);
    expect(missing).toMatchObject([{ productId: 'P2', skuId: 'K2', orderCount: 1, income: '30.0000' }]);
    expect(await profitMissingCostProvider(env.deps).missingCostSkus(env.scope, env.stores[0])).toEqual([
      { productId: 'P2', skuId: 'K2', merchantCode: null, productName: null, skuSpec: null, orderCount: 1, income: '30.0000' },
    ]);
  });
});
