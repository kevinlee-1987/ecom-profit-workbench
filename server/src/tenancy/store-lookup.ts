import type { Db } from '../shared/db.js';
import type { StoreBinding, StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { TenantScope } from '../shared/tenant/scope.js';

/**
 * 003 StoreBindingLookup 的正式实现（001 T035），查 001 的 Store 表：
 * - getBinding：店铺属于该租户、没有进入待删除、没有被清除时返回（UNBOUND、TRANSFERRED_OUT 的历史数据仍可查看）；
 *   上传前还要求 status = ACTIVE 且 syncEnabled（由上传服务按返回的 status / syncEnabled 判断，403 SYNC_PAUSED）
 * - ownerOfStore：运营方专用的反查
 */
export class DbStoreBindingLookup implements StoreBindingLookup {
  constructor(private readonly db: Db) {}

  async getBinding(scope: TenantScope, storeId: string): Promise<StoreBinding | null> {
    const s = await this.db.store.findFirst({
      where: { tenantId: scope.tenantId, id: storeId, status: { not: 'PENDING_DELETE' }, purgedAt: null },
    });
    return s ? { storeId: s.id, tenantId: s.tenantId, platform: s.platform, shopType: s.shopType, platformStoreId: s.platformStoreId, status: s.status, syncEnabled: s.syncEnabled } : null;
  }

  async listStores(scope: TenantScope): Promise<StoreBinding[]> {
    const list = await this.db.store.findMany({ where: { tenantId: scope.tenantId, status: { in: ['ACTIVE', 'UNBOUND'] }, purgedAt: null } });
    return list.map((s) => ({ storeId: s.id, tenantId: s.tenantId, platform: s.platform, shopType: s.shopType, platformStoreId: s.platformStoreId, status: s.status, syncEnabled: s.syncEnabled }));
  }

  async ownerOfStore(storeId: string): Promise<string | null> {
    const rows = await this.db.$queryRaw<Array<{ tenantId: string }>>`SELECT "tenantId" FROM "Store" WHERE "id" = ${storeId} LIMIT 1`;
    return rows[0]?.tenantId ?? null;
  }
}
