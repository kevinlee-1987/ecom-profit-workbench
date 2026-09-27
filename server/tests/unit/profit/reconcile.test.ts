import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { computeOrder, type ComputeOrderInput } from '../../../src/profit/core/compute-order.js';
import { reconcileOrder } from '../../../src/profit/core/reconcile.js';
import { expandPath } from '../../../src/profit/core/state-machine.js';
import type { ComponentResult, FeeKind } from '../../../src/profit/core/types.js';
import { varianceByFeeKind } from '../../../src/profit/core/variance.js';
import { D, money, sum } from '../../../src/shared/decimal.js';
import { billFlow, cost, feeRule, order, sellerFee } from '../../fixtures/profit/builders.js';

const base = (over: Partial<ComputeOrderInput> = {}): ComputeOrderInput => ({
  order: order({ orderNo: 'R-1', sellerIncome: '500.00', receivedAt: '2026-09-18T02:00:00Z' }),
  costs: [cost({ unitCost: '200.00' })],
  feeRules: [...PDD_FEE_DEFAULTS, feeRule({ id: 'ins', feeKind: 'SHIPPING_INSURANCE', method: 'FIXED_PER_ORDER', value: '0.35' })],
  sellerFee: sellerFee(),
  refundStats: { productRate: new D('0.05'), productSample: 40, storeRate: new D('0.05') },
  promoShare: money('20.00'),
  billFlows: [],
  ...over,
});
const flows = () => [
  billFlow({ orderNo: 'R-1', rawType: '交易收入', feeKind: 'INCOME', amount: '500.00' }),
  billFlow({ orderNo: 'R-1', rawType: '技术服务费', feeKind: 'TECH_SERVICE', amount: '-3.60' }),
  billFlow({ orderNo: 'R-1', rawType: '运费险', feeKind: 'SHIPPING_INSURANCE', amount: '-0.95' }),
];
const actual = (cs: ComponentResult[], kind: FeeKind) =>
  cs.find((c) => c.basis === 'ACTUAL' && c.feeKind === kind)?.amount.toFixed(4);

describe('reconcileOrder（FR-014、research R11）', () => {
  it('US3-1：状态变为实际，平台费取账单实扣，平台结算净额等于各流水之和（不变量 3）', () => {
    const r = computeOrder(base({ billFlows: flows() }));
    expect(r.status).toBe('ACTUAL');
    expect(r.platformSettlementNet?.toFixed(2)).toBe('495.45');
    expect(actual(r.components, 'TECH_SERVICE')).toBe('-3.6000');
    expect(actual(r.components, 'SHIPPING_INSURANCE')).toBe('-0.9500');
    expect(r.components.find((c) => c.basis === 'ACTUAL' && c.feeKind === 'TECH_SERVICE')?.source).toBe('BILL');
  });

  it('实际利润 = 平台结算净额 − 卖家侧成本（商品成本、面单、包材、推广费），不含预估售后损耗', () => {
    const r = computeOrder(base({ billFlows: flows() }));
    // 495.45 − 200 − 2.50 − 0.80 − 20 = 272.15
    expect(r.actualProfit?.toFixed(2)).toBe('272.15');
    expect(r.actualProfit?.equals(sum(r.components.filter((c) => c.basis === 'ACTUAL').map((c) => c.amount)))).toBe(true);
    expect(r.components.some((c) => c.basis === 'ACTUAL' && c.feeKind === 'REFUND_LOSS_EST')).toBe(false);
    expect(actual(r.components, 'GOODS_COST')).toBe('-200.0000');
    expect(actual(r.components, 'PROMO')).toBe('-20.0000');
  });

  it('预估口径保留，两个口径分开存储（宪章原则 III）', () => {
    const r = computeOrder(base({ billFlows: flows() }));
    expect(r.components.find((c) => c.basis === 'ESTIMATED' && c.feeKind === 'TECH_SERVICE')?.amount.toFixed(4)).toBe('-3.0000');
    expect(r.estimatedProfit.equals(sum(r.components.filter((c) => c.basis === 'ESTIMATED').map((c) => c.amount)))).toBe(true);
  });

  it('账单金额与订单金额不一致时以账单为准（改价、补差价）', () => {
    const r = computeOrder(
      base({
        billFlows: [
          billFlow({ orderNo: 'R-1', feeKind: 'INCOME', amount: '480.00' }),
          billFlow({ orderNo: 'R-1', feeKind: 'TECH_SERVICE', amount: '-2.88' }),
        ],
      }),
    );
    expect(actual(r.components, 'INCOME')).toBe('480.0000');
    expect(r.platformSettlementNet?.toFixed(2)).toBe('477.12');
  });

  it('US3-3：预估技术服务费 3.00、实扣 3.60 → 差异 0.60', () => {
    const r = computeOrder(base({ billFlows: flows() }));
    const tech = varianceByFeeKind(r).find((v) => v.feeKind === 'TECH_SERVICE');
    expect(tech?.estimated.toFixed(2)).toBe('-3.00');
    expect(tech?.actual.toFixed(2)).toBe('-3.60');
    expect(tech?.delta.abs().toFixed(2)).toBe('0.60');
  });

  it('差异报告只列出预估与实际不同的费用项', () => {
    const r = computeOrder(base({ billFlows: flows() }));
    const kinds = varianceByFeeKind(r).map((v) => v.feeKind);
    expect(kinds).toContain('SHIPPING_INSURANCE');
    expect(kinds).not.toContain('GOODS_COST');
  });

  it('不变量 7：账单先于确认收货到达，computeOrder 得到实际，事件路径为 预估 → 待结算 → 实际', () => {
    const r = computeOrder(base({ order: order({ orderNo: 'R-1', sellerIncome: '500.00', receivedAt: null }), billFlows: flows() }));
    expect(r.status).toBe('ACTUAL');
    expect(expandPath('ESTIMATED', r.status)).toEqual(['PENDING_SETTLEMENT', 'ACTUAL']);
    expect(expandPath('PENDING_SETTLEMENT', 'ACTUAL')).toEqual(['ACTUAL']);
    expect(expandPath('ACTUAL', 'ACTUAL')).toEqual([]);
  });

  it('没有账单流水时 reconcileOrder 不改变结果', () => {
    const before = computeOrder(base());
    expect(reconcileOrder(before, [])).toBe(before);
    expect(before.actualProfit).toBeNull();
    expect(before.platformSettlementNet).toBeNull();
  });

  it('同一类型的多笔流水合并为一个实际费用项，并记录流水号', () => {
    const r = computeOrder(
      base({
        billFlows: [
          billFlow({ flowNo: 'F-a', orderNo: 'R-1', feeKind: 'INCOME', amount: '400.00' }),
          billFlow({ flowNo: 'F-b', orderNo: 'R-1', feeKind: 'INCOME', amount: '100.00' }),
        ],
      }),
    );
    const income = r.components.filter((c) => c.basis === 'ACTUAL' && c.feeKind === 'INCOME');
    expect(income).toHaveLength(1);
    expect(income[0]?.amount.toFixed(2)).toBe('500.00');
    expect(income[0]?.params).toMatchObject({ flowNos: 'F-a,F-b', count: '2' });
  });
});
