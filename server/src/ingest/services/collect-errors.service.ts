import { z } from 'zod';
import { alert } from '../../shared/alert.js';
import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { isPlatform } from '../../platforms/index.js';
import type { IngestDeps } from '../deps.js';
import { UploadError } from './upload.service.js';

/** 插件任务的步骤（002 data-model SyncJob 状态机） */
const STEPS = ['QUEUED', 'EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER'] as const;
/** 已定义的错误码：适配器错误约定（002 contracts/platform-adapter.md）+ 插件自检 + 服务端拒收 */
export const COLLECT_CODES = [
  'LOGIN_EXPIRED',
  'RATE_LIMITED',
  'EXPORT_TIMEOUT',
  'ENTRY_CHANGED',
  'TRANSPORT_REJECTED',
  'NETWORK',
  'FILE_TOO_LARGE',
  'SELF_CHECK_FAILED',
  'PII_DETECTED',
  'STORE_MISMATCH',
  'STORE_BINDING_MISMATCH',
  'QUOTA_EXCEEDED',
  'FORMAT_MISMATCH',
  'SERVER_ERROR',
  // 009 research R9：平台要求验证码或安全验证，插件暂停这一类，等卖家手动验证
  'RISK_CONTROL',
] as const;
const OUTCOMES = ['DONE', 'FAILED', 'SKIPPED_LOGIN', 'PAUSED_FORMAT', 'REJECTED', 'ABORTED_STORE_CHANGED'] as const;
const KIND = z.enum(['ORDER', 'BILL', 'PROMO', 'PRODUCT', 'PROMO_REALTIME']);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
/** pageMarker 只能是接口路径或页面路由标识：字母数字和 / _ - . : # */
const PAGE_MARKER = /^[A-Za-z0-9/_\-.:#]{1,200}$/;

const collectErrorBody = z
  .object({
    /** 009：缺省按拼多多（旧版插件不带） */
    platform: z.string().refine(isPlatform, '不认识的平台').optional(),
    storeId: z.string().min(1).max(64).optional(),
    kind: KIND,
    step: z.enum(STEPS),
    code: z.enum(COLLECT_CODES),
    pluginVersion: version,
    adapterVersion: z.string().min(1).max(32),
    pageMarker: z.string(),
  })
  .strict();

const syncRoundBody = z
  .object({
    storeId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(100),
    purpose: z.enum(['REGULAR', 'PROMO_HOURLY', 'MANUAL', 'BACKFILL']),
    pluginVersion: version,
    startedAt: z.iso.datetime({ offset: true }),
    finishedAt: z.iso.datetime({ offset: true }),
    items: z
      .array(
        z
          .object({
            kind: KIND,
            subKind: z.string().regex(/^[A-Z_]{1,32}$/).optional(),
            outcome: z.enum(OUTCOMES),
            code: z.enum(COLLECT_CODES).optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();

function validation(e: z.ZodError): UploadError {
  return new UploadError(400, 'VALIDATION', e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
}

/** 店铺必须属于这个租户；返回店铺所在平台（没带店铺时为 null） */
async function assertStore(deps: Pick<IngestDeps, 'stores'>, scope: TenantScope, storeId: string | undefined): Promise<string | null> {
  if (!storeId) return null;
  const b = await deps.stores.getBinding(scope, storeId);
  if (!b) throw new UploadError(404, 'NOT_FOUND', '店铺不存在');
  return b.platform;
}

/**
 * 采集错误上报（003 T068）：pageMarker 不合法（过长、包含路径以外的字符）时直接丢弃，防止误传报表内容；
 * 按 (tenantId, platform, kind, step, code, pluginVersion) 在同一小时内合并计数，并发出 COLLECT_FAILED 告警（告警本身 30 分钟合并）。
 * 009：带上平台（缺省按拼多多）；带了店铺时平台必须与店铺所在平台一致。
 * @returns accepted 为 false 表示被丢弃
 */
export async function recordCollectError(
  deps: Pick<IngestDeps, 'db' | 'redis' | 'stores'>,
  scope: TenantScope,
  body: unknown,
  now: Date = new Date(),
): Promise<{ accepted: boolean }> {
  const parsed = collectErrorBody.safeParse(body);
  if (!parsed.success) throw validation(parsed.error);
  const b = parsed.data;
  if (!PAGE_MARKER.test(b.pageMarker)) return { accepted: false };
  const storePlatform = await assertStore(deps, scope, b.storeId);
  const platform = b.platform ?? storePlatform ?? 'PDD';
  if (storePlatform && storePlatform !== platform) throw new UploadError(400, 'VALIDATION', 'platform 与店铺所在平台不一致');

  const windowStart = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  await deps.db.$executeRaw`
    INSERT INTO "ExtensionErrorReport" ("id", "tenantId", "platform", "storeId", "kind", "step", "code", "pluginVersion", "adapterVersion", "pageMarker", "windowStart", "occurredAt", "count")
    VALUES (gen_random_uuid()::text, ${scope.tenantId}, ${platform}, ${b.storeId ?? null}, ${b.kind}, ${b.step}, ${b.code}, ${b.pluginVersion},
            ${b.adapterVersion}, ${b.pageMarker}, ${windowStart}, ${now}, 1)
    ON CONFLICT ("tenantId", "platform", "kind", "step", "code", "pluginVersion", "windowStart") DO UPDATE SET
      "count" = "ExtensionErrorReport"."count" + 1, "occurredAt" = EXCLUDED."occurredAt",
      "pageMarker" = EXCLUDED."pageMarker", "adapterVersion" = EXCLUDED."adapterVersion"
    WHERE "ExtensionErrorReport"."tenantId" = ${scope.tenantId}`;
  await alert(deps.redis, {
    code: 'COLLECT_FAILED',
    tenantId: scope.tenantId,
    ...(b.storeId ? { storeId: b.storeId } : {}),
    kind: b.kind,
    details: { platform, step: b.step, errorCode: b.code, pluginVersion: b.pluginVersion, pageMarker: b.pageMarker },
  });
  return { accepted: true };
}

/** 同步轮次统计（003 T068，002 SC-002）：按 roundId 幂等写入，重复上报时覆盖 */
export async function recordSyncRound(deps: Pick<IngestDeps, 'db' | 'stores'>, scope: TenantScope, body: unknown): Promise<void> {
  const parsed = syncRoundBody.safeParse(body);
  if (!parsed.success) throw validation(parsed.error);
  const b = parsed.data;
  await assertStore(deps, scope, b.storeId);
  const data = {
    storeId: b.storeId,
    purpose: b.purpose,
    pluginVersion: b.pluginVersion,
    startedAt: new Date(b.startedAt),
    finishedAt: new Date(b.finishedAt),
    items: b.items,
    updatedAt: new Date(),
  };
  await deps.db.syncRoundSummary.upsert({
    where: { tenantId_roundId: { tenantId: scope.tenantId, roundId: b.roundId } },
    create: { tenantId: scope.tenantId, roundId: b.roundId, ...data },
    update: data,
  });
}

/**
 * 运营统计：同步成功率 = DONE ÷ (全部 − SKIPPED_LOGIN)（002 SC-002），按轮次开始时间落在 [from, to) 统计。
 * 运营方专用的跨租户统计，不返回任何租户明细；没有可计的条目时返回 null。
 */
export async function syncSuccessRate(db: Db, q: { storeId?: string; from: Date; to: Date }): Promise<{ done: number; counted: number; rate: number | null }> {
  const rows = await db.$queryRaw<Array<{ done: bigint; counted: bigint }>>`
    SELECT count(*) FILTER (WHERE i->>'outcome' = 'DONE') AS done,
           count(*) FILTER (WHERE i->>'outcome' <> 'SKIPPED_LOGIN') AS counted
    FROM "SyncRoundSummary" s, jsonb_array_elements(s."items") AS i
    WHERE s."startedAt" >= ${q.from} AND s."startedAt" < ${q.to}
      AND (${q.storeId ?? null}::text IS NULL OR s."storeId" = ${q.storeId ?? null})`;
  const done = Number(rows[0]?.done ?? 0);
  const counted = Number(rows[0]?.counted ?? 0);
  return { done, counted, rate: counted === 0 ? null : done / counted };
}
