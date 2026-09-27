import type { Db } from '../../shared/db.js';
import { log } from '../../shared/log.js';

/**
 * 每小时把超过 expiresAt 的待确认批次改为 EXPIRED，并删除预览行（004 T024）。
 * 系统级任务：跨租户扫描只返回 (tenantId, id)，删除预览行时带上各自的 tenantId。
 */
export async function expireImports(db: Db, now: Date = new Date()): Promise<number> {
  const expired = await db.$queryRaw<Array<{ tenantId: string; id: string }>>`
    UPDATE "CostImportBatch" SET "status" = 'EXPIRED'
    WHERE "status" = 'PREVIEW_READY' AND "expiresAt" < ${now}
    RETURNING "tenantId", "id"`;
  for (const b of expired) await db.costImportRow.deleteMany({ where: { tenantId: b.tenantId, batchId: b.id } });
  if (expired.length > 0) log('info', 'costs.expire-imports', { count: expired.length });
  return expired.length;
}
