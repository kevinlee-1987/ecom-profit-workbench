import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Prisma, type IngestBatch } from '../../generated/prisma/client.js';
import type { IngestStatus } from '../../generated/prisma/enums.js';
import { guardJob } from '../../profit/jobs/guard.js';
import { alert } from '../../shared/alert.js';
import { safeLog } from '../core/safe-log.js';
import type { Tx } from '../../shared/db.js';
import { rawKey } from '../../shared/storage.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { SUCCESS, TERMINAL } from '../core/batch-status.js';
import { decide } from '../core/decide.js';
import { detectHeader, HEADER_SCAN_ROWS, idColumnIndexes } from '../core/header.js';
import { parseRows } from '../core/parse-rows.js';
import { scanPiiStream } from '../core/pii.js';
import { detectFormat, readFirstRows, readRows, readRowsAfter } from '../core/readers.js';
import { UnreadableFileError, type HeaderResult, type ReportSpec } from '../core/types.js';
import type { IngestDeps } from '../deps.js';
import * as batches from '../repo/batch.repo.js';
import type { FailureCode } from '../services/seller-message.js';
import { emitIngestCompleted } from './outbox.js';
import type { ProcessPayload } from './queue.js';

/** 同一店铺同一类报表正在重新解析时，延迟 30–60 秒再处理（research R9） */
export class RetryLaterError extends Error {
  constructor(readonly delayMs: number) {
    super(`稍后重试（${Math.round(delayMs / 1000)} 秒后）`);
    this.name = 'RetryLaterError';
  }
}

export const reparsingKey = (storeId: string, kind: string) => `reparsing:${storeId}:${kind}`;

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** 失败详情只能放列名、规则名、计数等，不能放单元格原文（宪章原则 I） */
type FailureDetails = Record<string, string | number | boolean | string[]>;

/**
 * 处理一个上传批次（003 T024）。数据类问题写入终态后正常返回（不重试）；系统错误抛出，由队列重试。
 * 日志只包含 {job, tenantId, storeId, batchId, kind, rowCount, errorCount, status, durationMs}，不记录任何单元格内容。
 */
export async function processBatch(deps: IngestDeps, payload: ProcessPayload): Promise<IngestStatus> {
  const started = Date.now();
  const scope = await guardJob(deps.stores, payload);
  const batch = await batches.get(deps.db, scope, payload.batchId);
  if (!batch || batch.storeId !== payload.storeId) throw new Error(`批次 ${payload.batchId} 不存在`);
  if (TERMINAL.has(batch.status)) return batch.status;

  if (await deps.redis.exists(reparsingKey(batch.storeId, batch.kind))) {
    throw new RetryLaterError(30_000 + Math.floor(Math.random() * 30_000));
  }

  const status = await run(deps, scope, batch);
  const done = await batches.get(deps.db, scope, batch.id);
  safeLog('info', 'ingest.process', {
    job: 'ingest.process',
    tenantId: scope.tenantId,
    storeId: batch.storeId,
    batchId: batch.id,
    kind: batch.kind,
    rowCount: done?.rowCount ?? 0,
    errorCount: done?.errorCount ?? 0,
    status,
    durationMs: Date.now() - started,
  });
  return status;
}

async function run(deps: IngestDeps, scope: TenantScope, batch: IngestBatch): Promise<IngestStatus> {
  // 系统错误重试时，批次可能停在 SCANNING / PARSING，从头开始
  await batches.transition(deps.db, scope, batch.id, batch.status, 'SCANNING');
  const path = deps.incoming.path(scope, batch.storeId, batch.id);
  if (!(await deps.incoming.exists(scope, batch.storeId, batch.id))) {
    throw new Error(`批次 ${batch.id} 的临时文件不存在`);
  }

  const finish = async (from: IngestStatus, to: IngestStatus, code: FailureCode, details: FailureDetails, extra = {}) => {
    const failure = { code, details };
    await deps.db.$transaction(async (tx) => {
      await batches.transition(tx, scope, batch.id, from, to, { failure, finishedAt: new Date(), ...extra });
      await batches.upsertSyncStatus(tx, scope, { ...batch, status: to, okCount: 0, failure });
    });
    await deps.incoming.remove(scope, batch.storeId, batch.id);
    return to;
  };

  // 1. 读取文件；无法读取时不保存原始文件
  let firstRows: string[][];
  try {
    firstRows = await readFirstRows(path, HEADER_SCAN_ROWS);
  } catch (e) {
    if (e instanceof UnreadableFileError) return finish('SCANNING', 'UNREADABLE', 'UNREADABLE', {});
    throw e;
  }

  // 2. 定位表头（只读取、不保存）；个人信息检查需要用表头识别编号列
  const spec = deps.registry.spec(batch.platform, batch.kind, batch.subKind, batch.shopType);
  // 告警里带上平台和店铺类型，报表改版时能看出是哪个平台（009 FR-020）
  const where = { platform: batch.platform, ...(batch.shopType ? { shopType: batch.shopType } : {}) };
  const header: HeaderResult = spec ? detectHeader(firstRows, spec) : { found: false };

  // 3. 个人信息检查：命中即拒收，立即删除临时文件，不保存
  let pii;
  try {
    pii =
      header.found && spec
        ? await scanPiiStream(readRows(path), header.header, idColumnIndexes(spec, header.columnMap))
        : await scanPiiStream(readRows(path), [], new Set(), firstRows);
  } catch (e) {
    if (e instanceof UnreadableFileError) return finish('SCANNING', 'UNREADABLE', 'UNREADABLE', {});
    throw e;
  }
  if (pii.hit) {
    await alert(deps.redis, {
      code: 'PII_DETECTED',
      tenantId: scope.tenantId,
      storeId: batch.storeId,
      kind: batch.kind,
      details: { columns: pii.columns, rules: pii.rules, ...where },
    });
    return finish('SCANNING', 'REJECTED_PII', 'PII_DETECTED', { columns: pii.columns, rules: pii.rules });
  }

  // 4. 报表中有店铺标识且与绑定的店铺不一致 → 拒收（FR-005）
  let storeIdInReport: string | null = null;
  if (header.found && spec?.storeIdColumn) {
    const idx = header.columnMap.get(spec.storeIdColumn);
    if (idx !== undefined) storeIdInReport = await firstValue(readRowsAfter(path, header.headerIndex + 1), idx);
  }
  if (storeIdInReport !== null && storeIdInReport !== batch.platformStoreIdReported) {
    return finish('SCANNING', 'REJECTED_STORE_MISMATCH', 'STORE_MISMATCH', {}, { storeIdInReport });
  }

  // 5. 通过检查后保存原始文件（格式不符的文件也保存，规则修正后可以重新解析）
  const ext = (await detectFormat(path)) === 'xlsx' ? 'xlsx' : 'csv';
  const key = rawKey(scope, batch.storeId, batch.kind, batch.id, ext, batch.receivedAt);
  const { size } = await stat(path);
  await deps.storage.putRaw(scope, key, createReadStream(path), size);

  const preamble = header.found ? firstRows.slice(0, header.headerIndex) : [];
  const exportedAtFromFile = spec?.exportedAt?.(preamble) ?? null;
  await batches.transition(deps.db, scope, batch.id, 'SCANNING', 'PARSING', {
    rawObjectKey: key,
    storeIdInReport,
    ruleVersion: spec?.ruleVersion ?? null,
    ...(exportedAtFromFile ? { exportedAt: exportedAtFromFile, exportedAtSource: 'FILE' as const } : {}),
  });
  const exportedAt = exportedAtFromFile ?? batch.exportedAt;

  const { status, changedDates } = await parseAndWrite(deps, scope, batch, path, { spec, header, exportedAt, updateSyncStatus: true });

  // 9. 提交之后发出事件（崩溃时由 outbox 补发）→ 删除临时文件
  if (SUCCESS.has(status)) {
    const done = await batches.get(deps.db, scope, batch.id);
    if (done) await emitIngestCompleted(deps, scope, done, changedDates);
  }
  await deps.incoming.remove(scope, batch.storeId, batch.id);
  return status;
}

/**
 * 表头检查 → 解析 → 判定 → 一个事务写入（003 T024 第 6–8 步）。处理任务和重新解析（T056）共用。
 * 调用时批次必须处于 PARSING；不删除临时文件、不发事件，由调用方负责。
 */
export async function parseAndWrite(
  deps: IngestDeps,
  scope: TenantScope,
  batch: IngestBatch,
  path: string,
  o: { spec: ReportSpec<unknown> | null; header: HeaderResult; exportedAt: Date; updateSyncStatus: boolean },
): Promise<{ status: IngestStatus; changedDates: string[] }> {
  const { spec, header } = o;
  const where = { platform: batch.platform, ...(batch.shopType ? { shopType: batch.shopType } : {}) };
  const alertOf = (code: string, details: FailureDetails, level?: 'info') =>
    alert(deps.redis, { code, tenantId: scope.tenantId, storeId: batch.storeId, kind: batch.kind, details: { ...details, ...where }, ...(level ? { level } : {}) });
  const finalize = async (tx: Tx, to: IngestStatus, okCount: number, failure: { code: FailureCode; details: FailureDetails } | null) => {
    if (o.updateSyncStatus) await batches.upsertSyncStatus(tx, scope, { ...batch, status: to, okCount, failure });
  };

  // 6. 找不到表头或缺必需列 → 格式不符（FR-007）
  if (!header.found || !spec || header.missing.length > 0) {
    const missing = header.found ? header.missing : ['(找不到表头)'];
    const unknown = header.found ? header.unknown : [];
    await alertOf('MISSING_COLUMNS', { missing, ...(spec ? { ruleVersion: spec.ruleVersion } : { reason: '没有注册该报表的规格' }) });
    const failure = { code: 'MISSING_COLUMNS' as const, details: { missing, unknown } };
    await deps.db.$transaction(async (tx) => {
      await batches.transition(tx, scope, batch.id, 'PARSING', 'FORMAT_MISMATCH', { failure, finishedAt: new Date(), unknownColumns: unknown });
      await finalize(tx, 'FORMAT_MISMATCH', 0, failure);
    });
    return { status: 'FORMAT_MISMATCH', changedDates: [] };
  }
  if (header.unknown.length > 0) await alertOf('UNKNOWN_COLUMNS', { unknown: header.unknown }, 'info');

  // 7. 解析 → 判定
  const parsed = await parseRows(readRowsAfter(path, header.headerIndex + 1), header.columnMap, spec, header.headerIndex + 2);
  const decision = decide(parsed.total, parsed.errors.length);
  const counts = { rowCount: parsed.total, okCount: parsed.ok.length, errorCount: parsed.errors.length, unknownColumns: header.unknown };

  if (decision === 'FORMAT_MISMATCH') {
    const details = { rowCount: parsed.total, errorCount: parsed.errors.length };
    await alertOf('ROW_ERROR_RATE', details);
    const failure = { code: 'ROW_ERROR_RATE' as const, details };
    await deps.db.$transaction(async (tx) => {
      await batches.recordErrors(tx, scope, batch.id, parsed.errors);
      await batches.transition(tx, scope, batch.id, 'PARSING', 'FORMAT_MISMATCH', { ...counts, failure, finishedAt: new Date() });
      await finalize(tx, 'FORMAT_MISMATCH', 0, failure);
    });
    return { status: 'FORMAT_MISMATCH', changedDates: [] };
  }

  // 8. 一个事务：写入器 + 行错误 + 批次状态 + 同步状态（research R7）
  const writer = deps.registry.writer(batch.kind);
  if (!writer) throw new Error(`没有注册 ${batch.kind} 的写入器`);
  const coverage = coverageOf(parsed.ok, spec, batch);
  const ctx = { batchId: batch.id, storeId: batch.storeId, platform: batch.platform, exportedAt: o.exportedAt, ruleVersion: spec.ruleVersion };
  const { changedDates, warnings = [] } = await deps.db.$transaction(
    async (tx) => {
      const r = await writer(tx, scope, ctx, parsed.ok);
      await batches.recordErrors(tx, scope, batch.id, parsed.errors);
      await batches.transition(tx, scope, batch.id, 'PARSING', decision, {
        ...counts,
        coverageFrom: new Date(`${coverage.from}T00:00:00Z`),
        coverageTo: new Date(`${coverage.to}T00:00:00Z`),
        failure: Prisma.DbNull,
        finishedAt: new Date(),
      });
      await finalize(tx, decision, parsed.ok.length, null);
      return r;
    },
    { timeout: 120_000 },
  );
  for (const w of warnings) await alertOf(w.code, w.details);
  return { status: decision, changedDates };
}

async function firstValue(rows: AsyncIterable<string[]>, idx: number): Promise<string | null> {
  for await (const r of rows) {
    const v = (r[idx] ?? '').trim();
    if (v !== '') return v;
  }
  return null;
}

/** 覆盖范围：由报表内容推出；空报表取插件上报的日期范围（FR-018） */
function coverageOf(rows: readonly unknown[], spec: ReportSpec<unknown>, batch: IngestBatch): { from: string; to: string } {
  if (rows.length === 0) return { from: ymd(batch.rangeFrom), to: ymd(batch.rangeTo) };
  let from = '9999-12-31';
  let to = '0000-01-01';
  for (const r of rows) {
    const d = spec.bizDateOf(r);
    if (d < from) from = d;
    if (d > to) to = d;
  }
  return { from, to };
}

/** 系统错误重试全部失败后：记为 FAILED 并告警（由 worker 的 failed 事件调用） */
export async function markFailed(deps: IngestDeps, payload: ProcessPayload, err: Error): Promise<void> {
  const scope = await guardJob(deps.stores, payload);
  const batch = await batches.get(deps.db, scope, payload.batchId);
  if (!batch || TERMINAL.has(batch.status)) return;
  const failure = { code: 'INTERNAL', details: { error: err.name } };
  await batches.transition(deps.db, scope, batch.id, batch.status, 'FAILED', { failure, finishedAt: new Date() });
  await batches.upsertSyncStatus(deps.db, scope, { ...batch, status: 'FAILED', okCount: 0, failure });
  await alert(deps.redis, { code: 'INGEST_FAILED', tenantId: scope.tenantId, storeId: batch.storeId, kind: batch.kind, details: { error: err.name } });
}
