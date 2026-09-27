import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { computeOrder, type ComputeOrderInput } from '../../../src/profit/core/compute-order.js';
import type { OrderInput } from '../../../src/profit/core/schemas.js';
import type { ComponentResult, FeeKind, OrderProfitResult } from '../../../src/profit/core/types.js';
import { D, money, sum } from '../../../src/shared/decimal.js';
import { billFlow, cost, feeRule, order, sellerFee, sellerFeeRow } from '../../fixtures/profit/builders.js';

type Raw = Parameters<typeof order>[0];

/**
 * 基准订单：收入 50、成本 20、技术服务费 0.30、运费险 0.35、面单 2.50、包材 0.80、推广费 5.50、售后损耗 4.97
 * 不含售后损耗的利润 = 50 − 20 − 0.30 − 0.35 − 2.50 − 0.80 − 5.50 = 20.55
 */
const input = (o: Raw = {}, over: Partial<ComputeOrderInput> = {}): ComputeOrderInput => ({
  order: order({ orderNo: 'RF-1', sellerIncome: '50.00', shippedAt: '2026-09-16T02:00:00Z', ...o }),
  costs: [cost({ unitCost: '20.00' })],
  feeRules: [...PDD_FEE_DEFAULTS, feeRule({ id: 'ins', feeKind: 'SHIPPING_INSURANCE', method: 'FIXED_PER_ORDER', value: '0.35' })],
  sellerFee: sellerFee(sellerFeeRow({ returnRecoveryRatio: '0.8' })),
  refundStats: { productRate: new D('0.1'), productSample: 40, storeRate: new D('0.05') },
  promoShare: money('5.50'),
  billFlows: [],
  ...over,
});
const est = (r: OrderProfitResult, kind: FeeKind): ComponentResult | undefined =>
  r.components.find((c) => c.basis === 'ESTIMATED' && c.feeKind === kind);
const refunded = (refundType: OrderInput['refundType'], extra: Raw = {}): Raw => ({
  refundType,
  refundedAt: '2026-09-20T02:00:00Z',
  ...extra,
});

describe('applyRefund（FR-017，data-model F）', () => {
  it('US4-1 发货前退款：收入、成本、面单、包材（以及平台费）全部冲回，推广费保留为损失', () => {
    const r = computeOrder(input(refunded('BEFORE_SHIP', { shippedAt: null })));
    expect(r.status).toBe('REVERSED');
    expect(r.estimatedProfit.toFixed(2)).toBe('-5.50');
    expect(r.income.isZero()).toBe(true);
    const rev = est(r, 'REFUND_REVERSAL');
    expect(rev?.source).toBe('REFUND');
    expect(rev?.params).toMatchObject({ refundType: 'BEFORE_SHIP', incomeReversed: '50', goodsCostReversed: '20', waybillReversed: '2.5', packagingReversed: '0.8' });
  });

  it('US4-2 仅退款：只冲回收入，成本、面单、包材、推广费都保留为损失', () => {
    const r = computeOrder(input(refunded('REFUND_ONLY')));
    expect(r.status).toBe('REVERSED');
    // 20.55 − 50 = −29.45
    expect(r.estimatedProfit.toFixed(2)).toBe('-29.45');
    expect(est(r, 'REFUND_REVERSAL')?.params).toMatchObject({ goodsCostReversed: '0', sellerSideReversed: '0' });
    expect(est(r, 'REFUND_REVERSAL')?.params).not.toHaveProperty('returnRecoveryRatio');
  });

  it('US4-3 退货退款且货已退回：成本按可回收比例（0.8）冲回，面单和推广费保留', () => {
    const r = computeOrder(input(refunded('RETURN_REFUND', { goodsReturned: true })));
    // 20.55 − 50 + 20 × 0.8 = −13.45
    expect(r.estimatedProfit.toFixed(2)).toBe('-13.45');
    expect(est(r, 'REFUND_REVERSAL')?.params).toMatchObject({ goodsCostReversed: '16', returnRecoveryRatio: '0.8' });
  });

  it('退货退款但货未退回：成本不冲回', () => {
    const r = computeOrder(input(refunded('RETURN_REFUND', { goodsReturned: false })));
    expect(r.estimatedProfit.toFixed(2)).toBe('-29.45');
  });

  it('可回收比例默认为 1（店铺没有设置时）', () => {
    const r = computeOrder(input(refunded('RETURN_REFUND', { goodsReturned: true }), { sellerFee: { rows: [] } }));
    expect(est(r, 'REFUND_REVERSAL')?.params).toMatchObject({ goodsCostReversed: '20', returnRecoveryRatio: '1' });
  });

  it('US4-4 部分退款 10 元：只冲回 10 元收入，其他成本不变，状态不变', () => {
    const r = computeOrder(input(refunded('PARTIAL', { refundAmount: '10.00' })));
    expect(r.status).toBe('ESTIMATED');
    expect(r.estimatedProfit.toFixed(2)).toBe('10.55');
    expect(r.income.toFixed(2)).toBe('40.00');
  });

  it('部分退款金额超过收入时，最多冲回全部收入', () => {
    const r = computeOrder(input(refunded('PARTIAL', { refundAmount: '80.00' })));
    expect(r.income.isZero()).toBe(true);
  });

  it('发生实际退款后移除预估售后损耗', () => {
    for (const t of ['BEFORE_SHIP', 'REFUND_ONLY', 'RETURN_REFUND', 'PARTIAL'] as const) {
      const r = computeOrder(input(refunded(t, { refundAmount: '5.00', goodsReturned: true })));
      expect(est(r, 'REFUND_LOSS_EST'), t).toBeUndefined();
    }
  });

  it('不变量 2 在冲回后仍然成立', () => {
    const r = computeOrder(input(refunded('RETURN_REFUND', { goodsReturned: true })));
    expect(r.estimatedProfit.equals(sum(r.components.filter((c) => c.basis === 'ESTIMATED').map((c) => c.amount)))).toBe(true);
  });

  it('US4-5：已结算为实际的订单发生售后退款 → 冲回，实际利润按账单和卖家侧冲回重新计算', () => {
    const flows = [
      billFlow({ orderNo: 'RF-1', feeKind: 'INCOME', amount: '50.00' }),
      billFlow({ orderNo: 'RF-1', feeKind: 'TECH_SERVICE', amount: '-0.30' }),
      billFlow({ orderNo: 'RF-1', rawType: '售后退款', feeKind: 'INCOME', amount: '-50.00' }),
    ];
    const settled = computeOrder(input({ receivedAt: '2026-09-18T02:00:00Z' }, { billFlows: flows.slice(0, 2) }));
    expect(settled.status).toBe('ACTUAL');
    const after = computeOrder(
      input({ receivedAt: '2026-09-18T02:00:00Z', ...refunded('RETURN_REFUND', { goodsReturned: true }) }, { billFlows: flows }),
    );
    expect(after.status).toBe('REVERSED');
    // 平台净额 −0.30；卖家侧：成本 −20、面单 −2.50、包材 −0.80、推广 −5.50，退回的货按 0.8 回收 +16 → −13.10
    expect(after.platformSettlementNet?.toFixed(2)).toBe('-0.30');
    expect(after.actualProfit?.toFixed(2)).toBe('-13.10');
  });

  it('退款被撤销（refundType 清空）后，结果与从未退款时完全一致', () => {
    const plain = (r: OrderProfitResult) => JSON.parse(JSON.stringify(r)) as unknown;
    const never = input();
    const revoked = { ...never, order: { ...never.order, refundType: null, refundedAt: null } };
    expect(plain(computeOrder(revoked))).toEqual(plain(computeOrder(never)));
  });
});
