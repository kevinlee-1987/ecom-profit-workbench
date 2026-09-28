import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { IngestKind } from '../../generated/prisma/enums.js';
import { FileTooLargeError } from '../../shared/incoming.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { IngestDeps } from '../deps.js';
import { INGEST_JOB_OPTIONS, jobIds } from '../jobs/queue.js';
import * as batches from '../repo/batch.repo.js';
import { isPlatform, platform } from '../../platforms/index.js';

/**
 * 插件上传报表（003 contracts/http-api.md 的 POST /api/ingest/uploads，research R2）。
 * 请求线程只做：字段校验 → 店铺归属 → 平台店铺一致性 → 配额 → 流式写入 incoming（计算 sha256）→ 去重 → 建批次并入队。
 * 个人信息检查需要读完整份文件，放在队列中进行（宪章：解析走队列）。
 */
export class UploadError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 429,
    readonly code: 'VALIDATION' | 'NOT_FOUND' | 'STORE_BINDING_MISMATCH' | 'PLATFORM_MISMATCH' | 'SYNC_PAUSED' | 'FILE_TOO_LARGE' | 'QUOTA_EXCEEDED',
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '必须是 YYYY-MM-DD');

export const uploadFields = z
  .object({
    /** 009：插件带上平台，与绑定不一致时 409 PLATFORM_MISMATCH；不带时按绑定的平台（兼容旧版插件） */
    platform: z.string().refine(isPlatform, '不认识的平台').optional(),
    storeId: z.string().min(1),
    kind: z.enum(['ORDER', 'BILL', 'PROMO', 'PRODUCT']),
    subKind: z.string().regex(/^[A-Z_]{1,32}$/).optional(),
    rangeFrom: date,
    rangeTo: date,
    downloadedAt: z.iso.datetime({ offset: true }),
    platformStoreId: z.string().min(1),
    pluginVersion: z.string().min(1).max(40),
  })
  .superRefine((f, ctx) => {
    if (f.rangeFrom > f.rangeTo) ctx.addIssue({ code: 'custom', path: ['rangeFrom'], message: 'rangeFrom 不能晚于 rangeTo' });
  });
export type UploadFields = z.infer<typeof uploadFields>;

const ALLOWED_EXT = /\.(csv|xlsx)$/i;

export type UploadResult = { httpStatus: 202; batchId: string; status: 'RECEIVED' } | { httpStatus: 200; batchId: string; status: 'DUPLICATE' };

/** 这个平台这一类报表允许的子类；不合法时返回提示 */
export function checkSubKind(p: string, kind: IngestKind, subKind: string | undefined): string | null {
  const allowed = platform(p).subKinds[kind];
  if (allowed.length > 0 && !allowed.includes(subKind ?? '')) return `subKind ${kind} 的 subKind 必须是 ${allowed.join('、')} 之一`;
  if (allowed.length === 0 && subKind) return `subKind ${kind} 没有 subKind`;
  return null;
}

export async function handleUpload(
  deps: IngestDeps,
  scope: TenantScope,
  rawFields: Record<string, string | undefined>,
  file: { name: string; stream: Readable },
): Promise<UploadResult> {
  const parsed = uploadFields.safeParse(rawFields);
  if (!parsed.success) {
    file.stream.resume();
    const issue = parsed.error.issues[0];
    throw new UploadError(400, 'VALIDATION', `${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim());
  }
  const f = parsed.data;
  if (!ALLOWED_EXT.test(file.name)) {
    file.stream.resume();
    throw new UploadError(400, 'VALIDATION', '只支持 CSV 和 XLSX 文件');
  }

  const binding = await deps.stores.getBinding(scope, f.storeId);
  if (!binding) {
    file.stream.resume();
    throw new UploadError(404, 'NOT_FOUND', '店铺不存在');
  }
  if (f.platform && f.platform !== binding.platform) {
    file.stream.resume();
    throw new UploadError(409, 'PLATFORM_MISMATCH', '上传的报表来自其他平台，与绑定的店铺不一致');
  }
  if (binding.platformStoreId !== f.platformStoreId) {
    file.stream.resume();
    throw new UploadError(409, 'STORE_BINDING_MISMATCH', '当前登录的店铺与绑定的店铺不一致');
  }
  // 子类按店铺所在平台校验（009 research R2：平台差异来自平台注册表）
  const subKindProblem = checkSubKind(binding.platform, f.kind, f.subKind);
  if (subKindProblem) {
    file.stream.resume();
    throw new UploadError(400, 'VALIDATION', subKindProblem);
  }
  if (binding.status !== 'ACTIVE' || !binding.syncEnabled) {
    file.stream.resume();
    throw new UploadError(403, 'SYNC_PAUSED', '这家店铺的同步已暂停（已解绑、待删除或超出套餐店铺数）');
  }

  const batchId = randomUUID();
  const base = {
    storeId: f.storeId,
    platform: binding.platform,
    shopType: binding.shopType ?? null,
    kind: f.kind,
    subKind: f.subKind ?? null,
    fileName: file.name.slice(0, 200),
    exportedAt: new Date(f.downloadedAt),
    exportedAtSource: 'PLUGIN' as const,
    rangeFrom: new Date(`${f.rangeFrom}T00:00:00Z`),
    rangeTo: new Date(`${f.rangeTo}T00:00:00Z`),
    pluginVersion: f.pluginVersion,
    platformStoreIdReported: f.platformStoreId,
  };

  const quota = await deps.quota.checkUpload(scope, f.storeId, f.kind);
  if (!quota.ok) {
    file.stream.resume();
    const b = await batches.create(deps.db, scope, {
      ...base,
      id: batchId,
      status: 'REJECTED_QUOTA',
      fileSize: 0,
      fileSha256: '',
      finishedAt: new Date(),
    });
    await batches.upsertSyncStatus(deps.db, scope, b);
    throw new UploadError(429, 'QUOTA_EXCEEDED', '同步次数超出套餐额度', { retryAfterSec: quota.retryAfterSec });
  }

  let written: { size: number; sha256: string };
  try {
    written = await deps.incoming.write(scope, f.storeId, batchId, file.stream, deps.maxUploadBytes);
  } catch (e) {
    if (e instanceof FileTooLargeError) {
      file.stream.resume();
      throw new UploadError(413, 'FILE_TOO_LARGE', e.message);
    }
    throw e;
  }

  const dup = await batches.findDuplicate(deps.db, scope, f.storeId, f.kind, written.sha256);
  if (dup) {
    await deps.incoming.remove(scope, f.storeId, batchId);
    await batches.create(deps.db, scope, {
      ...base,
      id: batchId,
      parentBatchId: dup.id,
      status: 'DUPLICATE',
      fileSize: written.size,
      fileSha256: written.sha256,
      finishedAt: new Date(),
    });
    return { httpStatus: 200, batchId: dup.id, status: 'DUPLICATE' };
  }

  await batches.create(deps.db, scope, {
    ...base,
    id: batchId,
    status: 'RECEIVED',
    fileSize: written.size,
    fileSha256: written.sha256,
  });
  await deps.queue.add(
    'ingest.process',
    { tenantId: scope.tenantId, storeId: f.storeId, batchId },
    { jobId: jobIds.process(batchId), ...INGEST_JOB_OPTIONS },
  );
  return { httpStatus: 202, batchId, status: 'RECEIVED' };
}
