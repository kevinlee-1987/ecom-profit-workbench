import { describe, expect, it } from 'vitest';
import { pickRefundRate, refundRateStats } from '../../../src/profit/core/refund-rate.js';

const rows = (productId: string, total: number, refunded: number) =>
  Array.from({ length: total }, (_, i) => ({ productId, refunded: i < refunded }));

describe('退款率（FR-006）', () => {
  it('商品退款率与店铺退款率分别计算', () => {
    const s = refundRateStats('p1', [...rows('p1', 40, 4), ...rows('p2', 60, 3)]);
    expect(s.productRate?.toString()).toBe('0.1');
    expect(s.productSample).toBe(40);
    expect(s.storeRate.toString()).toBe('0.07');
  });

  it('商品没有订单时 productRate 为 null，使用店铺退款率', () => {
    const s = refundRateStats('p9', rows('p2', 50, 5));
    expect(s.productRate).toBeNull();
    expect(pickRefundRate(s)).toMatchObject({ scope: 'STORE' });
    expect(pickRefundRate(s).rate.toString()).toBe('0.1');
  });

  it('样本恰好 30 单时使用商品退款率，29 单时使用店铺退款率', () => {
    expect(pickRefundRate(refundRateStats('p1', rows('p1', 30, 3))).scope).toBe('PRODUCT');
    expect(pickRefundRate(refundRateStats('p1', rows('p1', 29, 3))).scope).toBe('STORE');
  });

  it('没有任何订单时退款率为 0', () => {
    expect(refundRateStats('p1', []).storeRate.isZero()).toBe(true);
  });
});
