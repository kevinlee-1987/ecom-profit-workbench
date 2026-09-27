import { UnrecoverableError } from 'bullmq';
import type { StoreBindingLookup } from '../../shared/tenancy/store-lookup.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';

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
