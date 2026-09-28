import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';

/**
 * 看板可见的店铺（006 T014、research R3）：只有本租户 status = ACTIVE 的店铺。
 * UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 和已永久删除的店铺一律当作不存在。
 */
export interface DashboardStore {
  id: string;
  name: string;
  /** 009：平台和店铺类型（平台筛选、平台标识、费用项名称用） */
  platform: string;
  shopType: string | null;
  syncEnabled: boolean;
  boundAt: Date;
}

export async function listDashboardStores(db: Db, scope: TenantScope): Promise<DashboardStore[]> {
  return db.store.findMany({
    where: { tenantId: scope.tenantId, status: 'ACTIVE', purgedAt: null },
    select: { id: true, name: true, platform: true, shopType: true, syncEnabled: true, boundAt: true },
    orderBy: [{ boundAt: 'asc' }, { id: 'asc' }],
  });
}

/** 传入的 id 中属于本租户且 ACTIVE 的那些 */
export async function findOwnedStoreIds(db: Db, scope: TenantScope, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.store.findMany({ where: { tenantId: scope.tenantId, status: 'ACTIVE', purgedAt: null, id: { in: [...ids] } }, select: { id: true } });
  return rows.map((r) => r.id);
}
