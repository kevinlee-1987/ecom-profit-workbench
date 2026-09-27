import type { TenantScope } from '../../shared/tenant/scope.js';
import type { IngestDeps } from '../deps.js';

/**
 * 删除一个店铺的全部原始文件，并给该店铺的批次打上 rawPurgedAt（003 T059）。
 * 由 store.purge 事件处理（T070）调用；解绑时不立即删除（001 FR-017 的待删除期）。
 */
export async function deleteStoreRawFiles(deps: Pick<IngestDeps, 'db' | 'storage'>, scope: TenantScope, storeId: string): Promise<number> {
  const n = await deps.storage.deleteStorePrefix(scope, storeId);
  await deps.db.ingestBatch.updateMany({
    where: { tenantId: scope.tenantId, storeId, rawObjectKey: { not: null }, rawPurgedAt: null },
    data: { rawPurgedAt: new Date() },
  });
  return n;
}
