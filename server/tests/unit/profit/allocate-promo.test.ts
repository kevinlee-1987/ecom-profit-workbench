import { describe, expect, it } from 'vitest';
import { allocatePromo } from '../../../src/profit/core/allocate-promo.js';
import { money, sum } from '../../../src/shared/decimal.js';

describe('allocatePromo（FR-007）', () => {
  it('按订单收入比例分摊', () => {
    const { allocations, unallocated } = allocatePromo(money('100'), [
      { orderId: 'a', income: money('30') },
      { orderId: 'b', income: money('70') },
    ]);
    expect(allocations.get('a')?.toFixed(4)).toBe('30.0000');
    expect(allocations.get('b')?.toFixed(4)).toBe('70.0000');
    expect(unallocated.isZero()).toBe(true);
  });

  it('不变量 1：分摊之和加未分摊部分严格等于 spend', () => {
    const orders = Array.from({ length: 7 }, (_, i) => ({ orderId: `o${i}`, income: money(String(13 + i * 3.7)) }));
    const spend = money('123.4567');
    const { allocations, unallocated } = allocatePromo(spend, orders);
    expect(sum([...allocations.values()]).plus(unallocated).equals(spend)).toBe(true);
  });

  it('商品当日没有订单时全部进入未分摊', () => {
    const { allocations, unallocated } = allocatePromo(money('88.8'), []);
    expect(allocations.size).toBe(0);
    expect(unallocated.toFixed(4)).toBe('88.8000');
  });

  it('当日订单收入全为 0 时全部进入未分摊', () => {
    const { allocations, unallocated } = allocatePromo(money('10'), [{ orderId: 'a', income: money('0') }]);
    expect(allocations.get('a')?.isZero()).toBe(true);
    expect(unallocated.toFixed(4)).toBe('10.0000');
  });

  it('负收入（已冲回的订单）按 0 参与分摊', () => {
    const { allocations } = allocatePromo(money('10'), [
      { orderId: 'a', income: money('-5') },
      { orderId: 'b', income: money('20') },
    ]);
    expect(allocations.get('a')?.isZero()).toBe(true);
    expect(allocations.get('b')?.toFixed(4)).toBe('10.0000');
  });
});
