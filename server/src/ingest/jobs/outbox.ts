import type { IngestBatch } from '../../generated/prisma/client.js';
import { safeLog } from '../core/safe-log.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';
import type { IngestDeps } from '../deps.js';
import * as batches from '../repo/batch.repo.js';

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * 发出 ingest.completed（003 contracts/events-and-jobs.md、T025）：
 * 只在 SUCCEEDED / PARTIAL 时发出，每个批次一条；dateFrom/dateTo 取实际发生变化的日期范围，没有变化时取覆盖范围；
 * 重新解析产生的批次不发。发出后设置 eventEmittedAt，作为 outbox 标记。
 */
export async function emitIngestCompleted(
  deps: Pick<IngestDeps, 'db' | 'events'>,
  scope: TenantScope,
  batch: IngestBatch,
  changedDates: readonly string[] = [],
): Promise<void> {
  if (batch.triggeredBy !== 'PLUGIN' || batch.eventEmittedAt) return;
  const sorted = [...changedDates].sort();
  const dateFrom = sorted[0] ?? ymd(batch.coverageFrom) ?? ymd(batch.rangeFrom);
  const dateTo = sorted[sorted.length - 1] ?? ymd(batch.coverageTo) ?? ymd(batch.rangeTo);
  await deps.events.publish(
    'ingest.completed',
    { tenantId: scope.tenantId, storeId: batch.storeId, kind: batch.kind, dateFrom, dateTo, ingestId: batch.id },
    batch.id,
  );
  await batches.markEventEmitted(deps.db, scope, batch.id);
}

/**
 * worker 启动时补发：已成功入库、但在发出事件前进程崩溃的批次。
 * 补发时无法知道当时实际变化的日期，按覆盖范围发出（接收方按日期范围重算，结果不变）。
 */
export async function replayUnemitted(deps: Pick<IngestDeps, 'db' | 'events'>): Promise<number> {
  const pending = await batches.listUnemitted(deps.db);
  for (const p of pending) {
    const scope = tenantScope(p.tenantId);
    const batch = await batches.get(deps.db, scope, p.id);
    if (batch) await emitIngestCompleted(deps, scope, batch);
  }
  if (pending.length > 0) safeLog('info', 'ingest.outbox.replayed', { count: pending.length });
  return pending.length;
}
