import type { CostRecord, Prisma } from '../../generated/prisma/client.js';
import type { Db, Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { ymd } from '../core/dates.js';

/** 变更历史（004 T011，FR-013）：只追加，before / after 保存整条记录的快照 */
export interface ChangeEntry {
  entity: 'COST' | 'SELLER_FEE';
  entityId: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
  actorUserId: string;
  source: 'IMPORT' | 'ONLINE';
  importBatchId?: string;
}

export async function append(tx: Tx, scope: TenantScope, e: ChangeEntry): Promise<void> {
  await tx.costChangeLog.create({
    data: {
      tenantId: scope.tenantId,
      entity: e.entity,
      entityId: e.entityId,
      action: e.action,
      ...(e.before ? { before: e.before } : {}),
      ...(e.after ? { after: e.after } : {}),
      actorUserId: e.actorUserId,
      source: e.source,
      ...(e.importBatchId ? { importBatchId: e.importBatchId } : {}),
    },
  });
}

/** 成本记录快照：keyType、keyValue、storeId、unitCost、effectiveFrom（data-model §2） */
export function costSnapshot(r: CostRecord): Prisma.InputJsonValue {
  return {
    keyType: r.keyType,
    keyValue: r.keyValue,
    storeId: r.storeId,
    unitCost: r.unitCost.toFixed(4),
    effectiveFrom: ymd(r.effectiveFrom),
    version: r.version,
  };
}

export function listFor(db: Db | Tx, scope: TenantScope, entity: 'COST' | 'SELLER_FEE', entityIds: string[]) {
  return db.costChangeLog.findMany({ where: { tenantId: scope.tenantId, entity, entityId: { in: entityIds } }, orderBy: { at: 'asc' } });
}
