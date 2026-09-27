import { describe, expect, it } from 'vitest';
import { productBreakeven } from '../../../src/profit/core/breakeven.js';
import { money } from '../../../src/shared/decimal.js';

describe('productBreakeven（FR-009、FR-010、research R8）', () => {
  it('US2-1：成交价 50、推广前利润 12.5 → 利润率 25%，保本 ROI 4.00', () => {
    const r = productBreakeven([{ skuId: 'k1', income: money('50'), prePromoProfit: money('12.5') }]);
    expect(r.flag).toBe('OK');
    expect(r.margin?.toString()).toBe('0.25');
    expect(r.breakevenRoi?.toFixed(2)).toBe('4.00');
  });

  it('US2-3：利润率 ≤ 0 → 不推广也亏损，不给出保本 ROI', () => {
    const r = productBreakeven([{ skuId: 'k1', income: money('11.9'), prePromoProfit: money('-0.48') }]);
    expect(r.flag).toBe('LOSS_WITHOUT_PROMO');
    expect(r.breakevenRoi).toBeNull();
    expect(r.margin?.isNegative()).toBe(true);
    const zero = productBreakeven([{ skuId: 'k1', income: money('10'), prePromoProfit: money('0') }]);
    expect(zero.flag).toBe('LOSS_WITHOUT_PROMO');
  });

  it('多个 SKU 按成交额加权（不是各 SKU 利润率的平均）', () => {
    // SKU1：收入 100、利润 30（30%）；SKU2：收入 300、利润 30（10%）→ 加权 60 / 400 = 15%
    const r = productBreakeven([
      { skuId: 'k1', income: money('100'), prePromoProfit: money('30') },
      { skuId: 'k2', income: money('300'), prePromoProfit: money('30') },
    ]);
    expect(r.margin?.toString()).toBe('0.15');
    expect(r.breakevenRoi?.toFixed(4)).toBe('6.6667');
  });

  it('同一 SKU 的多笔订单合并；明细中可以看到各 SKU 的利润率', () => {
    const r = productBreakeven([
      { skuId: 'k1', income: money('50'), prePromoProfit: money('10') },
      { skuId: 'k1', income: money('50'), prePromoProfit: money('20') },
      { skuId: 'k2', income: money('100'), prePromoProfit: money('10') },
    ]);
    expect(r.skuDetail).toEqual([
      { skuId: 'k1', income: '100', prePromoProfit: '30', margin: '0.3' },
      { skuId: 'k2', income: '100', prePromoProfit: '10', margin: '0.1' },
    ]);
  });

  it('统计窗口内没有有成本的订单 → 数据不足', () => {
    expect(productBreakeven([]).flag).toBe('INSUFFICIENT_DATA');
    const zeroIncome = productBreakeven([{ skuId: 'k1', income: money('0'), prePromoProfit: money('0') }]);
    expect(zeroIncome.flag).toBe('INSUFFICIENT_DATA');
    expect(zeroIncome.margin).toBeNull();
  });
});
