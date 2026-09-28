import type { FeeRuleInput, OrderInput } from './schemas.js';
import { PLATFORM_FEE_KINDS, type PlatformFeeKind } from './types.js';

/**
 * 为一笔订单解析三种平台费用各自生效的规则（data-model B1）。
 * 优先级：店铺 + 类目覆盖 > 店铺覆盖 > 店铺类型 + 类目覆盖 > 店铺类型覆盖 > 类目覆盖 > 租户通用覆盖 > 适配器默认值；
 * 同一级别取下单时刻已生效的最新一条；更具体的一级还没有生效时退回到下一级。
 * 调用方只传入这家店所在平台、且店铺类型为空或与这家店相同的覆盖值（009 research R6）；
 * 这里再按店铺类型过滤一次，防止其他类型的覆盖被用上。
 */
export function resolveFeeRules(
  o: Pick<OrderInput, 'storeId' | 'categoryId' | 'orderedAt'>,
  overrides: readonly FeeRuleInput[],
  defaults: readonly FeeRuleInput[],
  shopType: string | null = null,
): Map<PlatformFeeKind, FeeRuleInput | null> {
  const at = o.orderedAt.getTime();
  const sameType = (r: FeeRuleInput) => !!r.shopType && r.shopType === shopType;
  const levels: Array<(r: FeeRuleInput) => boolean> = [
    (r) => r.storeId === o.storeId && !!o.categoryId && r.categoryId === o.categoryId,
    (r) => r.storeId === o.storeId && !r.categoryId,
    (r) => !r.storeId && sameType(r) && !!o.categoryId && r.categoryId === o.categoryId,
    (r) => !r.storeId && sameType(r) && !r.categoryId,
    (r) => !r.storeId && !r.shopType && !!o.categoryId && r.categoryId === o.categoryId,
    (r) => !r.storeId && !r.shopType && !r.categoryId,
  ];

  const result = new Map<PlatformFeeKind, FeeRuleInput | null>();
  for (const kind of PLATFORM_FEE_KINDS) {
    const effective = (list: readonly FeeRuleInput[]) =>
      list.filter((r) => r.feeKind === kind && r.effectiveFrom.getTime() <= at);
    const candidates = effective(overrides.filter((r) => r.origin === 'OVERRIDE' && (!r.shopType || r.shopType === shopType)));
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
