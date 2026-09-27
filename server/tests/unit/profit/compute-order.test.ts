import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { computeOrder, type ComputeOrderInput } from '../../../src/profit/core/compute-order.js';
import type { OrderProfitResult } from '../../../src/profit/core/types.js';
import { D, money, sum } from '../../../src/shared/decimal.js';
import { cost, order, sellerFee } from '../../fixtures/profit/builders.js';

const input = (over: Partial<ComputeOrderInput> = {}): ComputeOrderInput => ({
  order: order({ orderNo: 'O-9', sellerIncome: '50.00' }),
  costs: [cost({ unitCost: '20.00' })],
  feeRules: [...PDD_FEE_DEFAULTS],
  sellerFee: sellerFee(),
  refundStats: { productRate: new D('0.1'), productSample: 40, storeRate: new D('0.05') },
  promoShare: money('5.5'),
  billFlows: [],
  ...over,
});

/** 把结果序列化成可比较的纯数据 */
const plain = (r: OrderProfitResult): unknown => JSON.parse(JSON.stringify(r));

describe('computeOrder（contracts/core.md、research R15）', () => {
  it('不变量 6：同样的输入得到同样的输出', () => {
    const same = input();
    expect(plain(computeOrder(same))).toEqual(plain(computeOrder(same)));
  });

  it('推广份额作为 PROMO 项加入；prePromoProfit 等于 estimatedProfit 减去 PROMO 项', () => {
    const r = computeOrder(input());
    const promo = r.components.find((c) => c.feeKind === 'PROMO');
    expect(promo?.amount.toFixed(4)).toBe('-5.5000');
    expect(promo?.source).toBe('PROMO_REPORT');
    expect(r.promoPending).toBe(false);
    expect(r.estimatedProfit.equals(sum(r.components.filter((c) => c.basis === 'ESTIMATED').map((c) => c.amount)))).toBe(true);
    expect(r.prePromoProfit.equals(r.estimatedProfit.minus(promo?.amount ?? 0))).toBe(true);
  });

  it('promoShare = null（当日推广报表尚未同步）时 promoPending = true，且没有 PROMO 项', () => {
    const r = computeOrder(input({ promoShare: null }));
    expect(r.promoPending).toBe(true);
    expect(r.components.some((c) => c.feeKind === 'PROMO')).toBe(false);
  });

  it('推广份额为 0（当日商品没有推广）时 promoPending = false', () => {
    const r = computeOrder(input({ promoShare: money('0') }));
    expect(r.promoPending).toBe(false);
  });

  it('已确认收货的订单状态为待结算', () => {
    const r = computeOrder(input({ order: order({ receivedAt: '2026-09-18T02:00:00Z' }) }));
    expect(r.status).toBe('PENDING_SETTLEMENT');
  });

  it('结果只由输入决定，与订单当前状态无关：没有参数能传入当前状态', () => {
    // computeOrder 的签名里没有「当前状态」，重算已是 ACTUAL / REVERSED 的订单时，只要输入相同，结果就相同
    const same = input();
    const first = computeOrder(same);
    const again = computeOrder({ ...same });
    expect(plain(again)).toEqual(plain(first));
  });
});
