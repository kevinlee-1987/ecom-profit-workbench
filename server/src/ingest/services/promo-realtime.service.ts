import { z } from 'zod';
import { parseMoney } from '../core/money.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { IngestDeps } from '../deps.js';
import { UploadError } from './upload.service.js';
import { platform } from '../../platforms/index.js';

export const PROMO_REALTIME_MAX_BYTES = 1024 * 1024;

const moneyStr = z.string().max(32).transform((s, ctx) => {
  try {
    return parseMoney(s).toFixed(4);
  } catch {
    ctx.addIssue({ code: 'custom', message: '金额无法解析' });
    return z.NEVER;
  }
});

export const promoRealtimeBody = z
  .object({
    storeId: z.string().min(1).max(64),
    platformStoreId: z.string().min(1).max(64),
    capturedAt: z.iso.datetime({ offset: true }),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    plans: z
      .array(
        z
          .object({
            planId: z.string().min(1).max(64),
            planName: z.string().min(1).max(200),
            planType: z.string().regex(/^[A-Z_]{1,32}$/),
            spend: moneyStr,
            gmv: moneyStr,
          })
          .strict(),
      )
      .max(2000),
  })
  .strict();

/**
 * 写入实时推广快照（003 T067）：按 (tenantId, storeId, planId, bizDate) 写入，只有 capturedAt 比已有值更新时才覆盖。
 * 只供看板展示，不发 ingest.completed。
 */
export async function savePromoRealtime(deps: Pick<IngestDeps, 'db' | 'stores'>, scope: TenantScope, body: unknown): Promise<{ written: number }> {
  const parsed = promoRealtimeBody.safeParse(body);
  if (!parsed.success) throw new UploadError(400, 'VALIDATION', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  const b = parsed.data;
  const binding = await deps.stores.getBinding(scope, b.storeId);
  if (!binding) throw new UploadError(404, 'NOT_FOUND', '店铺不存在');
  if (binding.platformStoreId !== b.platformStoreId) throw new UploadError(409, 'STORE_BINDING_MISMATCH', '当前登录的店铺与绑定的店铺不一致');
  if (binding.status !== 'ACTIVE' || !binding.syncEnabled) throw new UploadError(403, 'SYNC_PAUSED', '这家店铺的同步已暂停');
  // 计划类型按店铺所在平台校验（009：平台注册表）
  const allowed = new Set(platform(binding.platform).planTypes.map((t) => t.value));
  const bad = b.plans.find((pl) => !allowed.has(pl.planType));
  if (bad) throw new UploadError(400, 'VALIDATION', `plans.planType: 不是这个平台的推广计划类型：${bad.planType}`);
  if (b.plans.length === 0) return { written: 0 };

  // 同一请求中同一个计划重复出现时，保留最后一条
  const plans = [...new Map(b.plans.map((p) => [p.planId, p])).values()];
  const col = <T>(f: (p: (typeof plans)[number]) => T) => plans.map(f);
  const capturedAt = new Date(b.capturedAt);
  const n = await deps.db.$executeRaw`
    INSERT INTO "PromoRealtimeSnapshot" ("id", "tenantId", "storeId", "planId", "bizDate", "planName", "planType", "spend", "gmv", "capturedAt", "updatedAt")
    SELECT gen_random_uuid()::text, ${scope.tenantId}, ${b.storeId}, t.plan_id, ${b.date}::date, t.plan_name, t.plan_type, t.spend, t.gmv, ${capturedAt}, now()
    FROM UNNEST(${col((p) => p.planId)}::text[], ${col((p) => p.planName)}::text[], ${col((p) => p.planType)}::text[],
                ${col((p) => p.spend)}::numeric[], ${col((p) => p.gmv)}::numeric[]) AS t(plan_id, plan_name, plan_type, spend, gmv)
    ON CONFLICT ("tenantId", "storeId", "planId", "bizDate") DO UPDATE SET
      "planName" = EXCLUDED."planName", "planType" = EXCLUDED."planType", "spend" = EXCLUDED."spend", "gmv" = EXCLUDED."gmv",
      "capturedAt" = EXCLUDED."capturedAt", "updatedAt" = now()
    WHERE "PromoRealtimeSnapshot"."tenantId" = ${scope.tenantId} AND EXCLUDED."capturedAt" > "PromoRealtimeSnapshot"."capturedAt"`;
  return { written: n };
}
