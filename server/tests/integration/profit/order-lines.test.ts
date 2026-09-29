import { afterAll, describe, expect, it } from 'vitest';
import { onIngestCompleted } from '../../../src/profit/jobs/events.js';
import { orderTrace } from '../../../src/profit/services/profit-query.service.js';
import { closeShared, drain, ingestEvent, makeProfitEnv, profits, seedBill, seedCost, seedOrders, seedSellerFee } from './helpers.js';

afterAll(closeShared);

const D = '2026-09-10';

/** 009 T026：一笔订单多行（子订单）：每行一份利润，账单流水按行分摊，订单追溯列出所有行 */
describe('订单行', () => {
  it('两行的订单按行计算；流水按成交收入比例分到行，两行结算净额之和等于整单；单行订单不受影响', async () => {
    const env = await makeProfitEnv();
    await seedSellerFee(env);
    await seedCost(env, 'SKU_ID', 'K1', '100');
    await seedCost(env, 'SKU_ID', 'K2', '50');
    await seedOrders(env, [
      { orderNo: 'O1', lineNo: '1', date: D, skuId: 'K1', income: '300', received: true },
      { orderNo: 'O1', lineNo: '2', date: D, skuId: 'K2', income: '200', received: true },
      { orderNo: 'O2', date: D, skuId: 'K1', income: '100', received: true },
    ]);
    await seedBill(env, [
      { flowNo: 'F1', orderNo: 'O1', rawType: '交易收入', amount: '500', at: '2026-09-12' },
      { flowNo: 'F2', orderNo: 'O1', rawType: '技术服务费', amount: '-1.0001', at: '2026-09-12' },
      { flowNo: 'F3', orderNo: 'O2', rawType: '交易收入', amount: '100', at: '2026-09-12' },
    ]);
    await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D), 'e1');
    await drain(env);

    const rows = await profits(env);
    expect(rows.map((r) => [r.orderNo, r.lineNo, r.status, r.platformSettlementNet?.toFixed(4)])).toEqual([
      ['O1', '1', 'ACTUAL', '299.3999'],
      ['O1', '2', 'ACTUAL', '199.6000'],
      ['O2', '', 'ACTUAL', '100.0000'],
    ]);

    // 按单收取的面单（每单 2 元）按两行的成交收入分到行，整单只收一份（代码审查）
    const waybill = (r: (typeof rows)[number]) => r.components.find((c) => c.feeKind === 'WAYBILL' && c.basis === 'ESTIMATED')?.amount.toFixed(4);
    expect(rows.map(waybill)).toEqual(['-1.2000', '-0.8000', '-2.0000']);

    const t = await orderTrace(env.deps, env.scope, { storeId: env.stores[0], orderNo: 'O1' });
    expect(t.lines.map((l) => [l.lineNo, l.order.skuId, l.profit?.components.find((c) => c.basis === 'ACTUAL' && c.feeKind === 'INCOME')?.amount])).toEqual([
      ['1', 'K1', '300.0000'],
      ['2', 'K2', '200.0000'],
    ]);
    // 顶层字段仍是第一行（旧页面兼容）；单行订单只有一行
    expect(t.order.skuId).toBe('K1');
    expect((await orderTrace(env.deps, env.scope, { storeId: env.stores[0], orderNo: 'O2' })).lines).toHaveLength(1);
  });
});
