import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { FileTooLargeError } from '../../shared/incoming.js';
import { HttpError, notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { ymd } from '../core/dates.js';
import type { CostDeps } from '../deps.js';
import { COST_JOB_OPTIONS, costJobIds } from '../jobs/queue.js';
import { assertCanManage, assertStore, type Actor } from './common.js';

const ALLOWED_EXT = /\.(xlsx|csv)$/i;
const ROWS_PAGE_SIZE = 100;

const uploadFields = z.object({
  storeId: z.string().min(1).max(64),
  sheet: z.enum(['SKU', 'PRODUCT']).optional(),
});

/**
 * 上传成本表（004 T023，contracts/http-api.md）：只做鉴权、权限、大小和频率校验，写入 incoming 后入队预览，返回 202。
 * 不保存文件原件（research R1）；每个租户每小时最多 importsPerHour 次（research R12）。
 */
export async function uploadImport(
  deps: CostDeps,
  actor: Actor,
  rawFields: Record<string, string | undefined>,
  file: { name: string; stream: Readable },
): Promise<{ batchId: string }> {
  const drain = () => file.stream.resume();
  try {
    await assertCanManage(deps, actor);
    const parsed = uploadFields.safeParse(rawFields);
    if (!parsed.success) throw new HttpError(400, 'VALIDATION', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
    const f = parsed.data;
    if (!ALLOWED_EXT.test(file.name)) throw new HttpError(400, 'VALIDATION', '只支持 xlsx 和 csv 文件');
    const isCsv = /\.csv$/i.test(file.name);
    if (isCsv && !f.sheet) throw new HttpError(400, 'VALIDATION', 'CSV 文件需要说明是「按 SKU」还是「按商品」（sheet 参数）');
    await assertStore(deps, actor.scope, f.storeId);
    await checkRate(deps, actor.scope);

    const batchId = randomUUID();
    let size: number;
    try {
      ({ size } = await deps.incoming.write(actor.scope, f.storeId, batchId, file.stream, deps.maxImportBytes));
    } catch (e) {
      if (e instanceof FileTooLargeError) throw new HttpError(413, 'FILE_TOO_LARGE', `文件不能超过 ${Math.round(deps.maxImportBytes / 1024 / 1024)} MB`);
      throw e;
    }
    await deps.db.costImportBatch.create({
      data: {
        id: batchId,
        tenantId: actor.scope.tenantId,
        storeId: f.storeId,
        fileName: file.name.slice(0, 200),
        fileSize: size,
        csvSheet: isCsv ? (f.sheet ?? null) : null,
        status: 'PARSING',
        createdBy: actor.userId,
      },
    });
    await deps.queue.add('cost.preview', { tenantId: actor.scope.tenantId, batchId }, { ...COST_JOB_OPTIONS, jobId: costJobIds.preview(batchId) });
    return { batchId };
  } catch (e) {
    drain();
    throw e;
  }
}

async function checkRate(deps: Pick<CostDeps, 'redis' | 'importsPerHour'>, scope: TenantScope): Promise<void> {
  const hour = Math.floor(Date.now() / 3_600_000);
  const key = `rate:cost-import:${scope.tenantId}:${hour}`;
  const n = await deps.redis.incr(key);
  if (n === 1) await deps.redis.expire(key, 3600);
  if (n > deps.importsPerHour) throw new HttpError(429, 'RATE_LIMITED', '导入太频繁，请稍后再试', { retryAfterSec: 3600 - Math.floor((Date.now() / 1000) % 3600) });
}

async function getBatchOr404(deps: Pick<CostDeps, 'db'>, scope: TenantScope, batchId: string) {
  const b = await deps.db.costImportBatch.findFirst({ where: { tenantId: scope.tenantId, id: batchId } });
  if (!b) throw notFoundError('导入批次');
  return b;
}

export async function getImport(deps: Pick<CostDeps, 'db'>, scope: TenantScope, batchId: string) {
  const b = await getBatchOr404(deps, scope, batchId);
  return {
    batchId: b.id,
    storeId: b.storeId,
    fileName: b.fileName,
    status: b.status,
    counts: b.counts,
    missingColumns: b.missingColumns,
    expiresAt: b.expiresAt?.toISOString() ?? null,
  };
}

const ACTIONS = ['NEW', 'CHANGED', 'UNCHANGED', 'ERROR'] as const;

export async function listImportRows(deps: Pick<CostDeps, 'db'>, scope: TenantScope, batchId: string, action: string | null, page: number) {
  await getBatchOr404(deps, scope, batchId);
  if (action && !(ACTIONS as readonly string[]).includes(action)) throw new HttpError(400, 'VALIDATION', `action 必须是 ${ACTIONS.join('、')} 之一`);
  const where = { tenantId: scope.tenantId, batchId, ...(action ? { action } : {}) };
  const p = Math.max(1, Math.floor(page) || 1);
  const [total, rows] = await Promise.all([
    deps.db.costImportRow.count({ where }),
    deps.db.costImportRow.findMany({ where, orderBy: [{ sheet: 'desc' }, { rowNumber: 'asc' }], skip: (p - 1) * ROWS_PAGE_SIZE, take: ROWS_PAGE_SIZE }),
  ]);
  return {
    total,
    page: p,
    pageSize: ROWS_PAGE_SIZE,
    items: rows.map((r) => ({
      sheet: r.sheet,
      rowNumber: r.rowNumber,
      action: r.action,
      keyType: r.keyType,
      keyValue: r.keyValue,
      shared: r.keyType !== null && r.storeId === null,
      dateRule: r.dateRule,
      effectiveFrom: r.effectiveFrom ? ymd(r.effectiveFrom) : null,
      previousUnitCost: r.previousUnitCost?.toFixed(4) ?? null,
      unitCost: r.unitCost?.toFixed(4) ?? null,
      errors: r.errors,
      warnings: r.warnings,
      productName: r.productName,
      skuSpec: r.skuSpec,
    })),
  };
}

/** 确认导入：只导入正确的行；过期返回 410；进入 COMMITTING 后入队（最终可能为 COMMITTED 或 STALE） */
export async function confirmImport(deps: CostDeps, actor: Actor, batchId: string, body: unknown, now: Date = new Date()): Promise<{ batchId: string; status: string }> {
  await assertCanManage(deps, actor);
  const mode = z.object({ mode: z.literal('ALL_VALID_ROWS') }).safeParse(body);
  if (!mode.success) throw new HttpError(400, 'VALIDATION', 'mode 必须是 ALL_VALID_ROWS');
  const b = await getBatchOr404(deps, actor.scope, batchId);
  if (b.status === 'EXPIRED' || (b.status === 'PREVIEW_READY' && b.expiresAt && b.expiresAt < now)) {
    throw new HttpError(410, 'EXPIRED', '预览已超过 24 小时，请重新上传');
  }
  if (b.status !== 'PREVIEW_READY') throw new HttpError(409, 'INVALID_STATE', `导入批次当前状态为 ${b.status}，不能确认`);
  const res = await deps.db.costImportBatch.updateMany({
    where: { tenantId: actor.scope.tenantId, id: batchId, status: 'PREVIEW_READY' },
    data: { status: 'COMMITTING', confirmedBy: actor.userId, mode: 'ALL_VALID_ROWS' },
  });
  if (res.count !== 1) throw new HttpError(409, 'INVALID_STATE', '导入批次状态已变化，请刷新');
  await deps.queue.add('cost.commit', { tenantId: actor.scope.tenantId, batchId }, { ...COST_JOB_OPTIONS, jobId: costJobIds.commit(batchId) });
  return { batchId, status: 'COMMITTING' };
}

export async function cancelImport(deps: CostDeps, actor: Actor, batchId: string): Promise<{ batchId: string; status: string }> {
  await assertCanManage(deps, actor);
  await getBatchOr404(deps, actor.scope, batchId);
  const res = await deps.db.costImportBatch.updateMany({
    where: { tenantId: actor.scope.tenantId, id: batchId, status: { in: ['PREVIEW_READY', 'FORMAT_REJECTED'] } },
    data: { status: 'CANCELLED' },
  });
  if (res.count !== 1) throw new HttpError(409, 'INVALID_STATE', '只有待确认的导入可以取消');
  await deps.db.costImportRow.deleteMany({ where: { tenantId: actor.scope.tenantId, batchId } });
  return { batchId, status: 'CANCELLED' };
}
