import { tenantScope } from '../../shared/tenant/scope.js';
import { safeLog } from '../core/safe-log.js';
import type { IngestDeps } from '../deps.js';

/** 原始文件保存 13 个月（CLAUDE.md、003 FR-004） */
export const RETENTION_MONTHS = 13;

export function retentionCutoff(now: Date = new Date()): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCMonth(d.getUTCMonth() - RETENTION_MONTHS);
  return d;
}

/**
 * 每天清理过期原始文件（003 T059，research R10）：覆盖结束日早于 13 个月前的批次，删除原始文件并设置 rawPurgedAt，
 * 批次元数据保留。按覆盖日期算（没有覆盖范围的按插件上报的日期范围）。
 * 重新解析的子批次与父批次共用同一个原始文件，按 key 一并标记。
 * 系统级扫描只取 (tenantId, key)，删除和更新都按各自的 TenantScope 执行。
 */
export async function purgeExpiredRaw(deps: Pick<IngestDeps, 'db' | 'storage'>, now: Date = new Date()): Promise<number> {
  const cutoff = retentionCutoff(now);
  let purged = 0;
  for (;;) {
    const due = await deps.db.$queryRaw<Array<{ tenantId: string; rawObjectKey: string }>>`
      SELECT DISTINCT "tenantId", "rawObjectKey" FROM "IngestBatch"
      WHERE "rawObjectKey" IS NOT NULL AND "rawPurgedAt" IS NULL
        AND COALESCE("coverageTo", "rangeTo") < ${cutoff}::date
      LIMIT 500`;
    if (due.length === 0) break;
    for (const d of due) {
      const scope = tenantScope(d.tenantId);
      await deps.storage.deleteRaw(scope, d.rawObjectKey);
      await deps.db.ingestBatch.updateMany({
        where: { tenantId: scope.tenantId, rawObjectKey: d.rawObjectKey, rawPurgedAt: null },
        data: { rawPurgedAt: now },
      });
      purged++;
    }
  }
  if (purged > 0) safeLog('info', 'ingest.purge', { job: 'ingest.purge', count: purged });
  return purged;
}
