import { keyScopeId, type CostKeyScope } from './types.js';

/** 一次成本变更：新增带 after，删除带 before，修正两者都有（值为 YYYY-MM-DD 的生效日期） */
export interface CostChange {
  key: CostKeyScope;
  before?: string;
  after?: string;
}

export interface CostChangedPayload {
  storeId?: string;
  keys: Array<{ keyType: CostKeyScope['keyType']; keyValue: string; storeId?: string }>;
  effectiveFrom: string;
}

/**
 * 生成 cost.changed 的 payload（contracts/events.md、research R8）：
 * 新增取新记录的日期；修正取新旧日期中较早的；删除取原记录的日期；整批取最小值，keys 去重。
 * 所有键都属于同一个店铺时填 storeId；有共用记录时为空（影响该租户所有店铺）。没有变更时返回 null。
 */
export function buildCostChangedEvent(changes: readonly CostChange[]): CostChangedPayload | null {
  let from: string | null = null;
  const keys = new Map<string, CostKeyScope>();
  for (const c of changes) {
    for (const d of [c.before, c.after]) if (d && (from === null || d < from)) from = d;
    keys.set(keyScopeId(c.key), c.key);
  }
  if (from === null || keys.size === 0) return null;
  const list = [...keys.values()];
  const stores = new Set(list.map((k) => k.storeId));
  const only = stores.size === 1 ? [...stores][0] : undefined;
  return {
    ...(only ? { storeId: only } : {}),
    keys: list.map((k) => ({ keyType: k.keyType, keyValue: k.keyValue, ...(k.storeId ? { storeId: k.storeId } : {}) })),
    effectiveFrom: from,
  };
}
