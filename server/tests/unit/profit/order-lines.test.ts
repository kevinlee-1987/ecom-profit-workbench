import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { computeOrder, type ComputeOrderInput } from '../../../src/profit/core/compute-order.js';
import { allocateFlowsToLines, shareOfOrder } from '../../../src/profit/core/order-lines.js';
import type { BillFlowInput } from '../../../src/profit/core/schemas.js';
import { D, money, sum } from '../../../src/shared/decimal.js';
import { billFlow, cost, order, sellerFee } from '../../fixtures/profit/builders.js';

const flows = (): BillFlowInput[] => [
  billFlow({ flowNo: 'F1', orderNo: 'T-1', rawType: '交易收入', feeKind: 'INCOME', amount: '500.00' }),
  billFlow({ flowNo: 'F2', orderNo: 'T-1', rawType: '技术服务费', feeKind: 'TECH_SERVICE', amount: '-1.0001' }),
  billFlow({ flowNo: 'F3', orderNo: 'T-1', rawType: '运费险', feeKind: 'SHIPPING_INSURANCE', amount: '-0.95' }),
];
const line = (id: string, lineNo: string, income: string) => ({ id, lineNo, income: new D(income) });
const amounts = (list: readonly BillFlowInput[] | undefined) => (list ?? []).map((f) => [f.flowNo, f.amount.toFixed(4)]);

const COSTS = [cost({ unitCost: '100.00' })];
const SELLER_FEE = sellerFee();
const input = (o: ReturnType<typeof order>, billFlows: readonly BillFlowInput[]): ComputeOrderInput => ({
  order: o,
  costs: COSTS,
  feeRules: PDD_FEE_DEFAULTS,
  sellerFee: SELLER_FEE,
  refundStats: { productRate: new D('0'), productSample: 40, storeRate: new D('0') },
  promoShare: money('0'),
  billFlows,
});

describe('按单收取的金额分到行', () => {
  it('按各行成交收入比例分摊，各行之和等于原金额；只有一行或没有位置信息时原样返回', () => {
    const weights = [new D('300'), new D('200'), new D('0.01')];
    const parts = [0, 1, 2].map((index) => shareOfOrder(new D('-2.0001'), { weights, index }));
    expect(sum(parts).toFixed(4)).toBe('-2.0001');
    expect(parts.map((p) => p.toFixed(4))).toEqual(['-1.2000', '-0.8000', '-0.0001']);
    expect(shareOfOrder(new D('2'), undefined).toFixed(4)).toBe('2.0000');
    expect(shareOfOrder(new D('2'), { weights: [new D('5')], index: 0 }).toFixed(4)).toBe('2.0000');
  });
});

/** 009 T025：一笔订单多行（子订单，research R5） */
describe('账单流水分摊到订单行', () => {
  it('两行的订单：每条流水按两行的成交收入比例分摊（最大余数法），两行之和等于整单', () => {
    const r = allocateFlowsToLines([line('a', '1', '300'), line('b', '2', '200')], flows());
    expect(amounts(r.get('a'))).toEqual([
      ['F1', '300.0000'],
      ['F2', '-0.6001'],
      ['F3', '-0.5700'],
    ]);
    expect(amounts(r.get('b'))).toEqual([
      ['F1', '200.0000'],
      ['F2', '-0.4000'],
      ['F3', '-0.3800'],
    ]);
    for (const f of flows()) expect(sum([...r.values()].flat().filter((x) => x.flowNo === f.flowNo).map((x) => x.amount)).toFixed(4)).toBe(f.amount.toFixed(4));

    // 两行分别算利润：平台结算净额之和等于整单流水之和
    const a = computeOrder(input(order({ id: 'a', orderNo: 'T-1', sellerIncome: '300' }), r.get('a') ?? []));
    const b = computeOrder(input(order({ id: 'b', orderNo: 'T-1', sellerIncome: '200' }), r.get('b') ?? []));
    expect((a.platformSettlementNet ?? new D(0)).plus(b.platformSettlementNet ?? new D(0)).toFixed(4)).toBe(sum(flows().map((f) => f.amount)).toFixed(4));
  });

  it('流水能按子订单号对上时直接给这一行，不分摊', () => {
    const list = [...flows(), billFlow({ flowNo: 'F4', orderNo: 'T-1', lineNo: '2', rawType: '佣金', feeKind: 'COMMISSION', amount: '-8.00' })];
    const r = allocateFlowsToLines([line('a', '1', '300'), line('b', '2', '200')], list);
    expect(amounts(r.get('b'))).toContainEqual(['F4', '-8.0000']);
    expect(amounts(r.get('a')).map(([no]) => no)).not.toContain('F4');
  });

  it('只有一行的订单（拼多多）：流水原样给这一行，结果与改动前完全一致', () => {
    const list = flows();
    const r = allocateFlowsToLines([line('a', '', '500')], list);
    expect(r.get('a')).toEqual(list);
    const before = computeOrder(input(order({ id: 'a', orderNo: 'T-1', sellerIncome: '500' }), list));
    const after = computeOrder(input(order({ id: 'a', orderNo: 'T-1', sellerIncome: '500' }), r.get('a') ?? []));
    expect(after.components).toEqual(before.components);
    expect([after.status, after.estimatedProfit.toFixed(4), after.actualProfit?.toFixed(4), after.platformSettlementNet?.toFixed(4)]).toEqual([
      before.status,
      before.estimatedProfit.toFixed(4),
      before.actualProfit?.toFixed(4),
      before.platformSettlementNet?.toFixed(4),
    ]);
  });

  it('各行收入都是 0（例如全部退款）：按行数平分，金额不丢', () => {
    const r = allocateFlowsToLines([line('a', '1', '0'), line('b', '2', '0')], [billFlow({ flowNo: 'F9', orderNo: 'T-1', feeKind: 'OTHER', amount: '-10.0001' })]);
    expect(sum([...r.values()].flat().map((f) => f.amount)).toFixed(4)).toBe('-10.0001');
    expect(amounts(r.get('a'))).toEqual([['F9', '-5.0001']]);
  });
});
