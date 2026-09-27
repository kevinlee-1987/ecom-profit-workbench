import { sum, type Dec } from '../../shared/decimal.js';
import type { FeeKind, OrderProfitResult } from './types.js';

export interface FeeKindVariance {
  feeKind: FeeKind;
  estimated: Dec;
  actual: Dec;
  /** 实际 − 预估；成本类为负数，delta 为负表示实际多扣了钱 */
  delta: Dec;
}

/** 按费用项比较预估与实际（FR-019，US3 场景 3），只列出有差额的项，按差额绝对值从大到小排序 */
export function varianceByFeeKind(r: OrderProfitResult): FeeKindVariance[] {
  const actualKinds = new Set(r.components.filter((c) => c.basis === 'ACTUAL').map((c) => c.feeKind));
  const total = (kind: FeeKind, basis: 'ESTIMATED' | 'ACTUAL') =>
    sum(r.components.filter((c) => c.feeKind === kind && c.basis === basis).map((c) => c.amount));

  const out: FeeKindVariance[] = [];
  for (const kind of actualKinds) {
    const estimated = total(kind, 'ESTIMATED');
    const actual = total(kind, 'ACTUAL');
    const delta = actual.minus(estimated);
    if (!delta.isZero()) out.push({ feeKind: kind, estimated, actual, delta });
  }
  return out.sort((a, b) => b.delta.abs().comparedTo(a.delta.abs()) || a.feeKind.localeCompare(b.feeKind));
}
