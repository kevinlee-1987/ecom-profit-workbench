import { describe, expect, it } from 'vitest';
import { D, fmtMoney, fmtPct, fmtRoi, largestRemainder, money, sum } from '../../../src/shared/decimal.js';

/** 固定种子的伪随机数，保证测试可重复 */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('money / sum', () => {
  it('从字符串精确构造，不经过浮点', () => {
    expect(sum([money('0.1'), money('0.2')]).equals(money('0.3'))).toBe(true);
  });

  it('空列表求和为 0', () => {
    expect(sum([]).isZero()).toBe(true);
  });

  it('拒绝无法解析的金额', () => {
    expect(() => money('12元')).toThrow();
  });
});

describe('largestRemainder', () => {
  it('1000 组随机输入下，各份之和严格等于 total', () => {
    const rnd = mulberry32(20260927);
    for (let i = 0; i < 1000; i++) {
      const total = new D(Math.floor(rnd() * 10_000_000)).div(10_000); // 最多 4 位小数
      const n = 1 + Math.floor(rnd() * 12);
      const weights = Array.from({ length: n }, () => new D(Math.floor(rnd() * 100_000)).div(100));
      const { parts, unallocated } = largestRemainder(total, weights);
      expect(parts).toHaveLength(n);
      const allZero = weights.every((w) => w.isZero());
      if (allZero) {
        expect(unallocated.equals(total)).toBe(true);
      } else {
        expect(sum(parts).plus(unallocated).equals(total)).toBe(true);
        expect(unallocated.isZero()).toBe(true);
      }
      for (const p of parts) {
        expect(p.isNegative()).toBe(false);
        expect(p.mod('0.0001').isZero()).toBe(true);
      }
    }
  });

  it('按权重比例分配，尾差给小数部分最大的一份', () => {
    const { parts } = largestRemainder(money('100'), [money('1'), money('1'), money('1')]);
    expect(parts.map((p) => p.toFixed(4))).toEqual(['33.3334', '33.3333', '33.3333']);
  });

  it('权重全为 0 时全部作为未分摊部分返回', () => {
    const { parts, unallocated } = largestRemainder(money('50'), [money('0'), money('0')]);
    expect(parts.every((p) => p.isZero())).toBe(true);
    expect(unallocated.toFixed(4)).toBe('50.0000');
  });

  it('没有任何权重时全部作为未分摊部分返回', () => {
    const { parts, unallocated } = largestRemainder(money('12.5'), []);
    expect(parts).toEqual([]);
    expect(unallocated.toFixed(4)).toBe('12.5000');
  });

  it('total 为 0 时每份都是 0', () => {
    const { parts, unallocated } = largestRemainder(money('0'), [money('3'), money('7')]);
    expect(parts.every((p) => p.isZero())).toBe(true);
    expect(unallocated.isZero()).toBe(true);
  });

  it('total 小数位超过最小单位时，多出的部分进入未分摊', () => {
    const { parts, unallocated } = largestRemainder(money('1.00005'), [money('1'), money('1')]);
    expect(sum(parts).plus(unallocated).equals(money('1.00005'))).toBe(true);
    expect(unallocated.toFixed(5)).toBe('0.00005');
  });

  it('拒绝负数权重和负数 total', () => {
    expect(() => largestRemainder(money('10'), [money('-1'), money('2')])).toThrow();
    expect(() => largestRemainder(money('-10'), [money('1')])).toThrow();
  });
});

describe('展示取整（FR-023）', () => {
  it('金额 2 位，四舍五入（0.005 → 0.01）', () => {
    expect(fmtMoney(money('0.005'))).toBe('0.01');
    expect(fmtMoney(money('0.004'))).toBe('0.00');
    expect(fmtMoney(money('-0.005'))).toBe('-0.01');
    expect(fmtMoney(money('1234567.891'))).toBe('1,234,567.89');
  });

  it('不输出负零', () => {
    expect(fmtMoney(money('-0.001'))).toBe('0.00');
    expect(fmtPct(money('-0.0001'))).toBe('0.0%');
  });

  it('ROI 2 位', () => {
    expect(fmtRoi(money('3.125'))).toBe('3.13');
    expect(fmtRoi(money('4'))).toBe('4.00');
  });

  it('利润率 1 位百分比', () => {
    expect(fmtPct(money('0.25'))).toBe('25.0%');
    expect(fmtPct(money('-0.0405'))).toBe('-4.1%');
    expect(fmtPct(money('0.00049'))).toBe('0.0%');
  });
});
