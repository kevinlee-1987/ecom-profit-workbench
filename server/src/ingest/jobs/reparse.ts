import { randomUUID } from 'node:crypto';
import type { IngestBatch } from '../../generated/prisma/client.js';
import { guardJob } from '../../profit/jobs/guard.js';
import { tryLock, lockRetryDelayMs } from '../../shared/lock.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { SUCCESS } from '../core/batch-status.js';
import { detectHeader, HEADER_SCAN_ROWS } from '../core/header.js';
import { readFirstRows } from '../core/readers.js';
import { safeLog } from '../core/safe-log.js';
import type { HeaderResult } from '../core/types.js';
import type { IngestDeps } from '../deps.js';
import * as batches from '../repo/batch.repo.js';
import { parseAndWrite, reparsingKey, RetryLaterError } from './process.js';
import type { ReparsePayload } from './queue.js';

const LOCK_TTL_MS = 60 * 60_000;
const FLAG_TTL_SEC = 60 * 60;
const day = (s: string) => new Date(`${s}T00:00:00Z`);

export const ingestLockKey = (storeId: string, kind: string) => `lock:ingest:${storeId}:${kind}`;

/**
 * 从原始文件重新解析（003 T056，research R9）。
 * 选出覆盖日期与 [from, to] 有交集、状态为 SUCCEEDED / PARTIAL / FORMAT_MISMATCH、原始文件仍在的插件批次，
 * 按 exportedAt 从早到晚逐个用当前规则重新解析（每个生成一条 REPARSE 子批次），沿用「较新者为准」，
 * 结果与重新上传同一批文件一致。全部完成后只发一次 rebuild.requested，不发 ingest.completed。
 */
export async function reparse(deps: IngestDeps, payload: ReparsePayload): Promise<{ batches: number; dateFrom: string; dateTo: string }> {
  const scope = await guardJob(deps.stores, payload);
  const lock = await tryLock(deps.redis, ingestLockKey(payload.storeId, payload.kind), LOCK_TTL_MS);
  if (!lock) throw new RetryLaterError(lockRetryDelayMs());
  const flag = reparsingKey(payload.storeId, payload.kind);
  await deps.redis.set(flag, '1', 'EX', FLAG_TTL_SEC);
  const started = Date.now();
  try {
    const parents = await selectBatches(deps, scope, payload);
    let dateFrom = payload.from;
    let dateTo = payload.to;
    let ruleVersion = '';
    for (const parent of parents) {
      const r = await reparseOne(deps, scope, parent);
      ruleVersion = r.ruleVersion ?? ruleVersion;
      for (const d of r.changedDates) {
        if (d < dateFrom) dateFrom = d;
        if (d > dateTo) dateTo = d;
      }
    }
    await deps.events.publish(
      'rebuild.requested',
      { tenantId: scope.tenantId, storeId: payload.storeId, dateFrom, dateTo, reason: `reparse:${payload.kind}:${ruleVersion || 'none'}` },
      randomUUID(),
    );
    safeLog('info', 'ingest.reparse', {
      job: 'ingest.reparse',
      tenantId: scope.tenantId,
      storeId: payload.storeId,
      kind: payload.kind,
      count: parents.length,
      durationMs: Date.now() - started,
    });
    return { batches: parents.length, dateFrom, dateTo };
  } finally {
    await deps.redis.del(flag);
    await lock.release();
  }
}

function selectBatches(deps: IngestDeps, scope: TenantScope, p: ReparsePayload): Promise<IngestBatch[]> {
  const from = day(p.from);
  const to = day(p.to);
  return deps.db.ingestBatch.findMany({
    where: {
      tenantId: scope.tenantId,
      storeId: p.storeId,
      kind: p.kind,
      triggeredBy: 'PLUGIN',
      status: { in: ['SUCCEEDED', 'PARTIAL', 'FORMAT_MISMATCH'] },
      rawObjectKey: { not: null },
      rawPurgedAt: null,
      // 覆盖日期与所选范围有交集；没有解析出覆盖范围的（格式不符）按插件上报的日期范围算
      OR: [
        { coverageFrom: { not: null, lte: to }, coverageTo: { gte: from } },
        { coverageFrom: null, rangeFrom: { lte: to }, rangeTo: { gte: from } },
      ],
    },
    orderBy: [{ exportedAt: 'asc' }, { receivedAt: 'asc' }],
  });
}

async function reparseOne(
  deps: IngestDeps,
  scope: TenantScope,
  parent: IngestBatch,
): Promise<{ changedDates: string[]; ruleVersion: string | null }> {
  const spec = deps.registry.spec(parent.platform, parent.kind, parent.subKind, parent.shopType);
  const child = await batches.create(deps.db, scope, {
    storeId: parent.storeId,
    platform: parent.platform,
    shopType: parent.shopType,
    kind: parent.kind,
    subKind: parent.subKind,
    status: 'PARSING',
    triggeredBy: 'REPARSE',
    parentBatchId: parent.id,
    fileName: parent.fileName,
    fileSize: parent.fileSize,
    fileSha256: parent.fileSha256,
    exportedAt: parent.exportedAt,
    exportedAtSource: parent.exportedAtSource,
    rangeFrom: parent.rangeFrom,
    rangeTo: parent.rangeTo,
    rawObjectKey: parent.rawObjectKey,
    ruleVersion: spec?.ruleVersion ?? null,
    pluginVersion: parent.pluginVersion,
    platformStoreIdReported: parent.platformStoreIdReported,
    storeIdInReport: parent.storeIdInReport,
  });
  try {
    const raw = await deps.storage.getRawStream(scope, parent.rawObjectKey ?? '');
    const { path } = await deps.incoming.write(scope, child.storeId, child.id, raw, Number.MAX_SAFE_INTEGER);
    const firstRows = await readFirstRows(path, HEADER_SCAN_ROWS);
    const header: HeaderResult = spec ? detectHeader(firstRows, spec) : { found: false };
    const preamble = header.found ? firstRows.slice(0, header.headerIndex) : [];
    const exportedAt = spec?.exportedAt?.(preamble) ?? parent.exportedAt;
    const { status, changedDates } = await parseAndWrite(deps, scope, child, path, { spec, header, exportedAt, updateSyncStatus: false });
    return { changedDates: SUCCESS.has(status) ? changedDates : [], ruleVersion: spec?.ruleVersion ?? null };
  } catch (e) {
    await batches
      .transition(deps.db, scope, child.id, 'PARSING', 'FAILED', { failure: { code: 'INTERNAL', details: { error: e instanceof Error ? e.name : 'unknown' } }, finishedAt: new Date() })
      .catch(() => undefined);
    throw e;
  } finally {
    await deps.incoming.remove(scope, child.storeId, child.id);
  }
}

