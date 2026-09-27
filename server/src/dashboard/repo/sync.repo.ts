import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { ReportKind } from '../types.js';

/** 所选店铺各类报表的同步状态（003 SyncStatus，006 T036） */
export async function syncStatusByStore(db: Db, scope: TenantScope, storeIds: readonly string[]) {
  if (storeIds.length === 0) return new Map<string, Array<{ kind: ReportKind; lastSuccessAt: Date | null; lastFailure: unknown }>>();
  const rows = await db.syncStatus.findMany({ where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] } }, select: { storeId: true, kind: true, lastSuccessAt: true, lastFailure: true } });
  const out = new Map<string, Array<{ kind: ReportKind; lastSuccessAt: Date | null; lastFailure: unknown }>>();
  for (const r of rows) {
    const list = out.get(r.storeId) ?? [];
    list.push({ kind: r.kind, lastSuccessAt: r.lastSuccessAt, lastFailure: r.lastFailure });
    out.set(r.storeId, list);
  }
  return out;
}
