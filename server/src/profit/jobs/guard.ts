import { UnrecoverableError } from 'bullmq';
import type { StoreBindingLookup } from '../../shared/tenancy/store-lookup.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';

/** 利润计算需要的店铺信息：平台和店铺类型（009：费率、账单映射按「平台 + 店铺类型」取） */
export interface StoreProfile {
  platform: string;
  shopType: string | null;
}

/** 同 guardJob，另外返回店铺的平台和店铺类型 */
export async function guardStore(lookup: StoreBindingLookup, payload: { tenantId: string; storeId: string }): Promise<{ scope: TenantScope; store: StoreProfile }> {
  const scope = tenantScope(payload.tenantId);
  const binding = await lookup.getBinding(scope, payload.storeId);
  if (!binding) throw new UnrecoverableError(`店铺 ${payload.storeId} 不属于任务中的租户，拒绝执行`);
  return { scope, store: { platform: binding.platform, shopType: binding.shopType ?? null } };
}

/**
 * 任务执行前的租户守卫（005 T020、research R12）：payload 中的 storeId 必须属于 payload.tenantId，
 * 否则抛 UnrecoverableError（不重试），不写入任何数据。003、004、005、007 的任务都经过这里。
 */
export async function guardJob(
  lookup: StoreBindingLookup,
  payload: { tenantId: string; storeId: string },
): Promise<TenantScope> {
  const scope = tenantScope(payload.tenantId);
  const binding = await lookup.getBinding(scope, payload.storeId);
  if (!binding) {
    throw new UnrecoverableError(`店铺 ${payload.storeId} 不属于任务中的租户，拒绝执行`);
  }
  return scope;
}
