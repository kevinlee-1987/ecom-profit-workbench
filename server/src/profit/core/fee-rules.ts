import type { FeeRuleInput, OrderInput } from './schemas.js';
import { PLATFORM_FEE_KINDS, type PlatformFeeKind } from './types.js';

/**
 * 为一笔订单解析三种平台费用各自生效的规则（data-model B1）。
 * 优先级：店铺 + 类目覆盖 > 店铺覆盖 > 类目覆盖 > 租户通用覆盖 > 适配器默认值；
 * 同一级别取下单时刻已生效的最新一条；更具体的一级还没有生效时退回到下一级。
 */
export function resolveFeeRules(
  o: Pick<OrderInput, 'storeId' | 'categoryId' | 'orderedAt'>,
  overrides: readonly FeeRuleInput[],
  defaults: readonly FeeRuleInput[],
): Map<PlatformFeeKind, FeeRuleInput | null> {
  const at = o.orderedAt.getTime();
  const levels: Array<(r: FeeRuleInput) => boolean> = [
    (r) => r.storeId === o.storeId && !!o.categoryId && r.categoryId === o.categoryId,
    (r) => r.storeId === o.storeId && !r.categoryId,
    (r) => !r.storeId && !!o.categoryId && r.categoryId === o.categoryId,
    (r) => !r.storeId && !r.categoryId,
  ];

  const result = new Map<PlatformFeeKind, FeeRuleInput | null>();
  for (const kind of PLATFORM_FEE_KINDS) {
    const effective = (list: readonly FeeRuleInput[]) =>
      list.filter((r) => r.feeKind === kind && r.effectiveFrom.getTime() <= at);
    const candidates = effective(overrides.filter((r) => r.origin === 'OVERRIDE'));
    let chosen: FeeRuleInput | null = null;
    for (const matches of levels) {
      chosen = latest(candidates.filter(matches));
      if (chosen) break;
    }
    result.set(kind, chosen ?? latest(effective(defaults)));
  }
  return result;
}

function latest(list: readonly FeeRuleInput[]): FeeRuleInput | null {
  let best: FeeRuleInput | null = null;
  for (const r of list) {
    if (!best || r.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = r;
  }
  return best;
}
