import { describe, expect, it } from 'vitest';
import { planVerdict } from '../../../src/profit/core/plan-verdict.js';
import { D, money, sum } from '../../../src/shared/decimal.js';

const margins = (entries: Record<string, string | null>) =>
  new Map(Object.entries(entries).map(([k, v]) => [k, v === null ? null : new D(v)]));

describe('planVerdict（FR-011..013、research R8）', () => {
  it('US2-2：花费 1000、成交额 3000、利润率 25% → 亏钱，估算亏损 250，每 100 元亏 25，建议目标 ROI 4.00', () => {
    const r = planVerdict({ spend: money('1000'), items: [{ productId: 'p1', gmv: money('3000') }] }, margins({ p1: '0.25' }));
    expect(r.verdict).toBe('LOSS');
    expect(r.actualRoi?.toFixed(2)).toBe('3.00');
    expect(r.breakevenRoi?.toFixed(2)).toBe('4.00');
    expect(r.estimatedLoss?.toFixed(2)).toBe('250.00');
    expect(r.lossPer100?.toFixed(2)).toBe('25.00');
    expect(r.suggestedMinRoi?.toFixed(2)).toBe('4.00');
    expect(r.lossWithoutPromo).toBe(false);
  });

  it('US2-4：花费为 0 → 无花费，不做除法', () => {
    const r = planVerdict({ spend: money('0'), items: [{ productId: 'p1', gmv: money('0') }] }, margins({ p1: '0.25' }));
    expect(r.verdict).toBe('NO_SPEND');
    expect(r.actualRoi).toBeNull();
    expect(r.estimatedLoss).toBeNull();
    expect(r.lossPer100).toBeNull();
  });

  it('US2-4：有花费无成交 → 全亏，不做除法', () => {
    const r = planVerdict({ spend: money('420'), items: [{ productId: 'p1', gmv: money('0') }] }, margins({ p1: '0.27' }));
    expect(r.verdict).toBe('SPEND_NO_SALES');
    expect(r.actualRoi?.isZero()).toBe(true);
    expect(r.estimatedLoss?.toFixed(2)).toBe('420.00');
    expect(r.lossPer100?.toFixed(2)).toBe('100.00');
    expect(r.suggestedMinRoi).toBeNull();
  });

  it('与保本 ROI 相差 ±10% 以内 → 接近保本（边界含 10%）', () => {
    // 保本 4.00：实际 3.60 与 4.40 恰好在边界上
    const at = (gmv: string) =>
      planVerdict({ spend: money('100'), items: [{ productId: 'p1', gmv: money(gmv) }] }, margins({ p1: '0.25' })).verdict;
    expect(at('360')).toBe('NEAR_BREAKEVEN');
    expect(at('440')).toBe('NEAR_BREAKEVEN');
    expect(at('359.99')).toBe('LOSS');
    expect(at('440.01')).toBe('PROFIT');
  });

  it('多商品计划按推广成交额加权：保本 ROI = Σgmv ÷ Σ(gmv × 利润率)', () => {
    // 60% 成交额来自 25% 利润率的商品，40% 来自 28%：Σ(gmv×m) = 1848×0.25 + 1232×0.28 = 806.96
    const r = planVerdict(
      {
        spend: money('700'),
        items: [
          { productId: 'p1', gmv: money('1848'), spend: money('420') },
          { productId: 'p5', gmv: money('1232'), spend: money('280') },
        ],
      },
      margins({ p1: '0.25', p5: '0.28' }),
    );
    expect(r.breakevenRoi?.toFixed(4)).toBe('3.8168');
    expect(r.actualRoi?.toFixed(2)).toBe('4.40');
    expect(r.verdict).toBe('PROFIT');
    expect(r.productDetail.map((d) => [d.productId, d.gmvShare.toString(), d.breakevenRoi?.toFixed(2), d.flag])).toEqual([
      ['p1', '0.6', '4.00', 'OK'],
      ['p5', '0.4', '3.57', 'OK'],
    ]);
  });

  it('productDetail 的 gmvShare 之和严格等于 1', () => {
    const r = planVerdict(
      {
        spend: money('100'),
        items: [
          { productId: 'a', gmv: money('1') },
          { productId: 'b', gmv: money('1') },
          { productId: 'c', gmv: money('1') },
        ],
      },
      margins({ a: '0.2', b: '0.2', c: '0.2' }),
    );
    expect(sum(r.productDetail.map((d) => d.gmvShare)).toString()).toBe('1');
  });

  it('有成交的商品利润率未知 → 无法判断', () => {
    const r = planVerdict(
      { spend: money('100'), items: [{ productId: 'p1', gmv: money('300') }, { productId: 'p2', gmv: money('100') }] },
      margins({ p1: '0.25', p2: null }),
    );
    expect(r.verdict).toBe('UNKNOWN');
    expect(r.breakevenRoi).toBeNull();
    expect(r.estimatedLoss).toBeNull();
    expect(r.productDetail.find((d) => d.productId === 'p2')?.flag).toBe('INSUFFICIENT_DATA');
  });

  it('Σ(gmv × 利润率) ≤ 0 → 亏钱且不推广也亏损：没有保本 ROI 和建议，估算亏损照常计算', () => {
    const r = planVerdict({ spend: money('300'), items: [{ productId: 'p4', gmv: money('1500') }] }, margins({ p4: '-0.04' }));
    expect(r.verdict).toBe('LOSS');
    expect(r.lossWithoutPromo).toBe(true);
    expect(r.breakevenRoi).toBeNull();
    expect(r.suggestedMinRoi).toBeNull();
    // 300 − 1500 × (−0.04) = 360
    expect(r.estimatedLoss?.toFixed(2)).toBe('360.00');
    expect(r.lossPer100?.toFixed(2)).toBe('120.00');
    expect(r.productDetail[0]?.flag).toBe('LOSS_WITHOUT_PROMO');
  });

  it('建议最低目标 ROI 向上取 2 位小数', () => {
    // 保本 1 / 0.32 = 3.125 → 3.13
    const r = planVerdict({ spend: money('860'), items: [{ productId: 'p2', gmv: money('2150') }] }, margins({ p2: '0.32' }));
    expect(r.verdict).toBe('LOSS');
    expect(r.suggestedMinRoi?.toFixed(2)).toBe('3.13');
    expect(r.estimatedLoss?.toFixed(2)).toBe('172.00');
  });
});
