import { forbiddenError, notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { CostDeps } from '../deps.js';

/** 请求身份：tenantId 只来自会话（宪章原则 II） */
export interface Actor {
  scope: TenantScope;
  userId: string;
}

/** storeId 必须属于当前租户，否则 404（不区分「不存在」和「不属于」） */
export async function assertStore(deps: Pick<CostDeps, 'stores'>, scope: TenantScope, storeId: string): Promise<void> {
  if (!storeId || !(await deps.stores.getBinding(scope, storeId))) throw notFoundError('店铺');
}

/** 写接口要求 canManageCosts 权限（FR-020） */
export async function assertCanManage(deps: Pick<CostDeps, 'permissions'>, actor: Actor): Promise<void> {
  if (!(await deps.permissions.canManageCosts(actor.scope, actor.userId))) throw forbiddenError();
}

export async function storeCount(deps: Pick<CostDeps, 'stores'>, scope: TenantScope): Promise<number> {
  return (await deps.stores.listStores(scope)).length;
}
