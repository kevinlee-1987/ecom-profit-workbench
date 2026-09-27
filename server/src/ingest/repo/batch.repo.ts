import { Prisma } from '../../generated/prisma/client.js';
import type { IngestKind, IngestStatus } from '../../generated/prisma/enums.js';
import type { IngestBatchUncheckedCreateInput } from '../../generated/prisma/models.js';
import type { Db, Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { assertBatchTransition, SUCCESS } from '../core/batch-status.js';
import type { ParsedRowError } from '../core/types.js';

/** 批次仓储（003 T011）：所有函数的第一个参数都是 TenantScope（宪章原则 II） */
type DbLike = Db | Tx;

export const MAX_ROW_ERRORS = 1000;

export class ConcurrentTransitionError extends Error {
  constructor(batchId: string, from: IngestStatus) {
    super(`批次 ${batchId} 的状态已不是 ${from}，放弃本次迁移`);
    this.name = 'ConcurrentTransitionError';
  }
}

export function create(db: DbLike, scope: TenantScope, data: Omit<IngestBatchUncheckedCreateInput, 'tenantId'>) {
  return db.ingestBatch.create({ data: { ...data, tenantId: scope.tenantId } });
}

export function get(db: DbLike, scope: TenantScope, batchId: string) {
  return db.ingestBatch.findFirst({ where: { tenantId: scope.tenantId, id: batchId } });
}

/** 按状态机迁移；只有当前状态仍是 from 时才更新（乐观并发控制） */
export async function transition(
  db: DbLike,
  scope: TenantScope,
  batchId: string,
  from: IngestStatus,
  to: IngestStatus,
  patch: Omit<Parameters<DbLike['ingestBatch']['updateMany']>[0]['data'], 'status'> = {},
): Promise<void> {
  assertBatchTransition(from, to);
  const res = await db.ingestBatch.updateMany({
    where: { tenantId: scope.tenantId, id: batchId, status: from },
    data: { ...patch, status: to },
  });
  if (res.count !== 1) throw new ConcurrentTransitionError(batchId, from);
}

/** 与已成功入库的插件批次内容相同（FR-006） */
export function findDuplicate(db: DbLike, scope: TenantScope, storeId: string, kind: IngestKind, sha256: string) {
  return db.ingestBatch.findFirst({
    where: {
      tenantId: scope.tenantId,
      storeId,
      kind,
      fileSha256: sha256,
      triggeredBy: 'PLUGIN',
      status: { in: [...SUCCESS] },
    },
    orderBy: { receivedAt: 'asc' },
  });
}

/** 写入行错误：一个批次最多保存 1,000 条，超出部分只计数（批次上的 errorCount 记录总数） */
export async function recordErrors(db: DbLike, scope: TenantScope, batchId: string, errors: readonly ParsedRowError[]): Promise<number> {
  const kept = errors.slice(0, MAX_ROW_ERRORS);
  if (kept.length > 0) {
    await db.ingestRowError.createMany({ data: kept.map((e) => ({ ...e, tenantId: scope.tenantId, batchId })) });
  }
  return kept.length;
}

export function listErrors(db: DbLike, scope: TenantScope, batchId: string, page: number, pageSize = 100) {
  return db.ingestRowError.findMany({
    where: { tenantId: scope.tenantId, batchId },
    orderBy: { rowNumber: 'asc' },
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
}

/** 更新店铺该类报表的同步状态；成功时刷新 lastSuccessAt */
export async function upsertSyncStatus(
  db: DbLike,
  scope: TenantScope,
  b: { id: string; storeId: string; kind: IngestKind; status: IngestStatus; okCount: number; failure: unknown },
  at: Date = new Date(),
): Promise<void> {
  const success = SUCCESS.has(b.status);
  const failure = b.failure === null || b.failure === undefined ? undefined : (b.failure as object);
  await db.syncStatus.upsert({
    where: { tenantId_storeId_kind: { tenantId: scope.tenantId, storeId: b.storeId, kind: b.kind } },
    create: {
      tenantId: scope.tenantId,
      storeId: b.storeId,
      kind: b.kind,
      lastBatchId: b.id,
      lastResult: b.status,
      lastCount: b.okCount,
      ...(success ? { lastSuccessAt: at, lastSuccessBatchId: b.id } : {}),
      ...(failure ? { lastFailure: failure } : {}),
    },
    update: {
      lastBatchId: b.id,
      lastResult: b.status,
      lastCount: b.okCount,
      ...(success ? { lastSuccessAt: at, lastSuccessBatchId: b.id, lastFailure: Prisma.DbNull } : {}),
      ...(failure ? { lastFailure: failure } : {}),
    },
  });
}

export function listSyncStatus(db: DbLike, scope: TenantScope, storeId: string) {
  return db.syncStatus.findMany({ where: { tenantId: scope.tenantId, storeId }, orderBy: { kind: 'asc' } });
}

export async function markEventEmitted(db: DbLike, scope: TenantScope, batchId: string, at: Date = new Date()): Promise<void> {
  await db.ingestBatch.updateMany({ where: { tenantId: scope.tenantId, id: batchId }, data: { eventEmittedAt: at } });
}

/**
 * 系统级扫描（worker 启动时的 outbox 补发）：找出已成功入库、但还没发出 ingest.completed 的插件批次。
 * 跨租户查询只返回 (tenantId, batchId)，之后每个批次都按自己的 TenantScope 处理。
 */
export function listUnemitted(db: Db): Promise<Array<{ tenantId: string; id: string }>> {
  return db.$queryRaw<Array<{ tenantId: string; id: string }>>`
    SELECT "tenantId", "id" FROM "IngestBatch"
    WHERE "status" IN ('SUCCEEDED', 'PARTIAL') AND "triggeredBy" = 'PLUGIN' AND "eventEmittedAt" IS NULL
    ORDER BY "finishedAt" ASC LIMIT 1000`;
}
