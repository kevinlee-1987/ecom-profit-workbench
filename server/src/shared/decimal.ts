import { Decimal } from 'decimal.js';

/**
 * 全项目统一的十进制类型：精度 40 位，四舍五入（ROUND_HALF_UP）。
 * 金额、费率、ROI、利润率一律用它计算，只在展示层取整（宪章原则 III，FR-023）。
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

const MONEY_PATTERN = /^-?\d+(\.\d+)?$/;

/** 从字符串构造金额。只接受纯数字字符串，拒绝千分位、单位等格式（这些由报表解析负责清洗）。 */
export function money(value: string | Dec): Dec {
  if (typeof value !== 'string') return new D(value);
  const s = value.trim();
  if (!MONEY_PATTERN.test(s)) throw new Error(`无法解析的金额：${value}`);
  return new D(s);
}

export function sum(list: readonly Dec[]): Dec {
  return list.reduce<Dec>((acc, v) => acc.plus(v), new D(0));
}

/**
 * 最大余数法：把 total 按 weights 的比例分成若干份，每份是 unit 的整数倍，
 * 各份之和加上 unallocated 严格等于 total。
 * - 权重全为 0（或没有权重）时，全部作为 unallocated 返回
 * - total 中小于 unit 的零头进入 unallocated
 */
export function largestRemainder(
  total: Dec,
  weights: readonly Dec[],
  unit: string | Dec = '0.0001',
): { parts: Dec[]; unallocated: Dec } {
  if (total.isNegative()) throw new Error('largestRemainder 的 total 不能为负数');
  if (weights.some((w) => w.isNegative())) throw new Error('largestRemainder 的权重不能为负数');

  const step = new D(unit);
  const weightSum = sum(weights);
  if (weightSum.isZero()) {
    return { parts: weights.map(() => new D(0)), unallocated: total };
  }

  const totalUnits = total.div(step).floor();
  const residue = total.minus(totalUnits.times(step));

  const exact = weights.map((w) => totalUnits.times(w).div(weightSum));
  const floors = exact.map((e) => e.floor());
  let leftover = totalUnits.minus(sum(floors)).toNumber(); // 余下的最小单位个数，一定小于份数

  const order = exact
    .map((e, i) => ({ i, frac: e.minus(floors[i] as Dec) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);

  const units = [...floors];
  for (const { i } of order) {
    if (leftover <= 0) break;
    units[i] = (units[i] as Dec).plus(1);
    leftover -= 1;
  }

  return { parts: units.map((u) => u.times(step)), unallocated: residue };
}

function withoutNegativeZero(s: string): string {
  return /^-0(\.0+)?%?$/.test(s) ? s.slice(1) : s;
}

function groupThousands(fixed: string): string {
  const negative = fixed.startsWith('-');
  const body = negative ? fixed.slice(1) : fixed;
  const [int = '0', frac] = body.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (negative ? '-' : '') + grouped + (frac !== undefined ? `.${frac}` : '');
}

/** 金额展示：2 位小数、千分位 */
export function fmtMoney(v: Dec): string {
  return groupThousands(withoutNegativeZero(v.toFixed(2)));
}

/** ROI 展示：2 位小数 */
export function fmtRoi(v: Dec): string {
  return withoutNegativeZero(v.toFixed(2));
}

/** 比率展示：1 位小数的百分比 */
export function fmtPct(v: Dec): string {
  return withoutNegativeZero(`${v.times(100).toFixed(1)}%`);
}
