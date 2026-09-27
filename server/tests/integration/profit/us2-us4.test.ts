import { afterAll, describe, expect, it } from 'vitest';
import { yesterdayShanghai } from '../../../src/profit/jobs/breakeven.js';
import { onIngestCompleted } from '../../../src/profit/jobs/events.js';
import { planVerdict } from '../../../src/profit/core/plan-verdict.js';
import { breakeven, orderEvents, variance } from '../../../src/profit/services/profit-query.service.js';
import { D } from '../../../src/shared/decimal.js';
import { closeShared, daily, drain, ingestEvent, makeProfitEnv, profits, seedBill, seedCost, seedOrders, seedPromo, seedSellerFee, updateOrder, type ProfitEnv } from './helpers.js';

afterAll(closeShared);

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function base(env: ProfitEnv) {
  await seedSellerFee(env);
  await seedCost(env, 'SKU_ID', 'K1', '40');
  await seedCost(env, 'SKU_ID', 'K2', '60');
  await seedCost(env, 'SKU_ID', 'K3', '10');
}

describe('找出亏钱的推广计划（005 US2 接入）', () => {
  it('计划判定与 planVerdict 用同样输入算出的结果一致；窗口内没订单的商品扩到 30 天；统计期截止到昨天', async () => {
    const env = await makeProfitEnv();
    await base(env);
    const Y = yesterdayShanghai();
    const today = addDays(Y, 1);
    await seedOrders(env, [
      { orderNo: 'O1', date: Y, productId: 'P1', skuId: 'K1', income: '100' }, // 推广前利润 56.4
      { orderNo: 'O2', date: Y, productId: 'P2', skuId: 'K2', income: '50' }, // 推广前利润 -13.3，不推广也亏
      { orderNo: 'O3', date: addDays(Y, -10), productId: 'P3', skuId: 'K3', income: '20' }, // 只在 30 天窗口内
      { orderNo: 'O4', date: today, productId: 'P1', skuId: 'K1', income: '999' }, // 今天的订单不进统计期
    ]);
    await seedPromo(env, [Y], [
      { planId: 'PL1', productId: 'P1', date: Y, spend: '50', gmv: '100' },
      { planId: 'PL2', productId: 'P2', date: Y, spend: '10', gmv: '50' },
      { planId: 'PL3', productId: 'P1', date: Y, spend: '20', gmv: '0' },
    ]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', addDays(Y, -10), today), 'e1');
    await onIngestCompleted(env.deps, ingestEvent(env, 'PROMO', Y), 'e2');
    await drain(env);

    const r = await breakeven(env.deps, env.scope, { storeIds: [env.stores[0]], window: 7 });
    expect(r.asOfDate).toBe(Y);
    const byId = new Map(r.products.map((p) => [p.productId, p]));
    expect(byId.get('P1')).toMatchObject({ prePromoMargin: '0.56400000', flag: 'OK', effectiveWindowDays: 7, income: '100.0000' });
    expect(byId.get('P2')).toMatchObject({ flag: 'LOSS_WITHOUT_PROMO', breakevenRoi: null });
    expect(byId.get('P3')).toMatchObject({ effectiveWindowDays: 30, flag: 'OK' });

    const margins = new Map([
      ['P1', D('0.564')],
      ['P2', D('-0.266')],
    ]);
    for (const [planId, items] of [
      ['PL1', [{ productId: 'P1', gmv: D('100'), spend: D('50') }]],
      ['PL2', [{ productId: 'P2', gmv: D('50'), spend: D('10') }]],
      ['PL3', [{ productId: 'P1', gmv: D('0'), spend: D('20') }]],
    ] as const) {
      const expected = planVerdict({ spend: items[0].spend, items: [...items] }, margins);
      const got = r.plans.find((p) => p.planId === planId);
      expect(got, planId).toMatchObject({
        verdict: expected.verdict,
        lossWithoutPromo: expected.lossWithoutPromo,
        estimatedLoss: expected.estimatedLoss?.toFixed(4) ?? null,
        breakevenRoi: expected.breakevenRoi?.toFixed(8) ?? null,
      });
      expect(got?.productDetail).toEqual([
        { productId: items[0].productId, spend: items[0].spend.toFixed(4), gmv: items[0].gmv.toFixed(4), gmvShare: items[0].gmv.isZero() ? '0.00000000' : '1.00000000', breakevenRoi: expected.productDetail[0]?.breakevenRoi?.toFixed(8) ?? null, flag: expected.productDetail[0]?.flag },
      ]);
    }
    expect(r.plans.map((p) => [p.planId, p.verdict])).toEqual([
      ['PL1', 'PROFIT'],
      ['PL2', 'LOSS'],
      ['PL3', 'SPEND_NO_SALES'],
    ]);
  });
});

describe('结算后对账为实际利润（005 US3 接入）', () => {
  it('对账后为 ACTUAL；未匹配流水进店铺级；两种日期口径的月合计差额等于跨月结算的金额；差异报告', async () => {
    const env = await makeProfitEnv();
    await base(env);
    await seedOrders(env, [
      { orderNo: 'O1', date: '2026-08-31', income: '100', received: true },
      { orderNo: 'O2', date: '2026-09-05', income: '100', received: true },
    ]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', '2026-08-31', '2026-09-05'), 'e1');
    await drain(env);
    expect((await profits(env)).map((p) => p.status)).toEqual(['PENDING_SETTLEMENT', 'PENDING_SETTLEMENT']);

    await seedBill(env, [
      { flowNo: 'F1', orderNo: 'O1', rawType: '交易收入', amount: '100', at: '2026-09-02' },
      { flowNo: 'F2', orderNo: 'O1', rawType: '技术服务费', amount: '-0.8', at: '2026-09-02' },
      { flowNo: 'F3', orderNo: 'O2', rawType: '交易收入', amount: '100', at: '2026-09-06' },
      { flowNo: 'F4', orderNo: null, rawType: '技术服务费', amount: '-3', at: '2026-09-06' },
      { flowNo: 'F5', orderNo: 'NOPE', rawType: '交易收入', amount: '5', at: '2026-09-07' },
    ]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'BILL', '2026-09-02', '2026-09-07'), 'e2');
    await drain(env);

    const list = await profits(env);
    expect(list.map((p) => [p.orderNo, p.status, p.actualProfit?.toFixed(2), p.settlementBizDate?.toISOString().slice(0, 10)])).toEqual([
      ['O1', 'ACTUAL', '56.20', '2026-09-02'],
      ['O2', 'ACTUAL', '57.00', '2026-09-06'],
    ]);
    const unmatched = await env.deps.db.unmatchedBillFlow.findMany({ where: { tenantId: env.tenantId }, orderBy: { amount: 'asc' } });
    expect(unmatched.map((u) => [u.feeKind, u.amount.toFixed(2)])).toEqual([
      ['TECH_SERVICE', '-3.00'],
      ['INCOME', '5.00'],
    ]);

    const sumActual = async (basis: 'ORDER_DATE' | 'SETTLEMENT_DATE', month: string) =>
      (await daily(env, basis)).filter((r) => r.bizDate.toISOString().startsWith(month)).reduce((s, r) => s.plus(r.actualProfit.toString()), D(0));
    const augOrder = await sumActual('ORDER_DATE', '2026-08');
    const augSettle = await sumActual('SETTLEMENT_DATE', '2026-08');
    expect(augOrder.minus(augSettle).toFixed(2)).toBe('56.20'); // O1：8 月下单、9 月结算
    const sepOrder = await sumActual('ORDER_DATE', '2026-09');
    const sepSettle = await sumActual('SETTLEMENT_DATE', '2026-09');
    expect(sepSettle.minus(sepOrder).toFixed(2)).toBe('56.20');

    const v = await variance(env.deps, env.scope, { storeId: env.stores[0], from: '2026-08-01', to: '2026-09-30' });
    expect(v.orders.map((o) => [o.orderNo, o.diff])).toEqual([
      ['O2', '0.6000'],
      ['O1', '-0.2000'], // 账单扣了 0.8，预估 0.6
    ]);
    expect(v.byFeeKind['TECH_SERVICE']).toEqual({ estimated: '-1.2000', actual: '-0.8000', diff: '0.4000' });
  });
});

describe('退款冲回（005 US4 接入）', () => {
  it('已是 ACTUAL 的订单发生售后退款 → REVERSED；事件历史可以查到每一步', async () => {
    const env = await makeProfitEnv();
    await base(env);
    await seedOrders(env, [{ orderNo: 'O1', date: '2026-09-05', income: '100', received: true }]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', '2026-09-05'), 'e1');
    await drain(env);
    await seedBill(env, [{ flowNo: 'F1', orderNo: 'O1', rawType: '交易收入', amount: '100', at: '2026-09-06' }]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'BILL', '2026-09-06'), 'e2');
    await drain(env);
    await updateOrder(env, 'O1', { refundType: 'REFUND_ONLY', refundAmount: '100', refundedAt: new Date('2026-09-08T02:00:00Z'), rawRefundStatus: '仅退款' });
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', '2026-09-05'), 'e3');
    await drain(env);

    const [p] = await profits(env);
    expect(p?.status).toBe('REVERSED');
    const ev = await orderEvents(env.deps, env.scope, p?.orderId ?? '');
    expect(ev.items.map((e) => [e.fromStatus, e.toStatus, e.reason])).toEqual([
      [null, 'PENDING_SETTLEMENT', 'created'],
      ['PENDING_SETTLEMENT', 'ACTUAL', 'reconcile'],
      ['ACTUAL', 'REVERSED', 'recalc'],
    ]);
  });
});
