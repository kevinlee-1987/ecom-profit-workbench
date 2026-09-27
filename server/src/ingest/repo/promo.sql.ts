import type { Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { PromoRow } from '../core/rows.js';
import type { WriterContext } from '../registry.js';

const CHUNK = 1000;

/**
 * 推广日数据批量写入（003 T047，research R6）：唯一键 (storeId, planId, productId, bizDate)，
 * 重叠的推广报表取导出时间较新的那份（US3-2）。所有语句都带 tenantId 条件。
 * @returns 实际发生写入的 bizDate
 */
export async function upsertPromos(tx: Tx, scope: TenantScope, ctx: WriterContext, rows: readonly PromoRow[]): Promise<string[]> {
  const changed = new Set<string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const col = <T>(f: (r: PromoRow) => T) => chunk.map(f);
    const result = await tx.$queryRaw<Array<{ bizDate: Date }>>`
      INSERT INTO "promo_daily" (
        "id", "tenantId", "storeId", "platform", "planId", "planName", "planType", "productId", "bizDate", "spend", "gmv",
        "sourceBatchId", "sourceExportedAt", "ruleVersion", "updatedAt"
      )
      SELECT
        gen_random_uuid()::text, ${scope.tenantId}, ${ctx.storeId}, ${ctx.platform}, t.plan_id, t.plan_name, t.plan_type,
        t.product_id, t.biz_date, t.spend, t.gmv, ${ctx.batchId}, ${ctx.exportedAt}, ${ctx.ruleVersion}, now()
      FROM UNNEST(
        ${col((r) => r.planId)}::text[], ${col((r) => r.planName)}::text[], ${col((r) => r.planType)}::text[],
        ${col((r) => r.productId)}::text[], ${col((r) => r.bizDate)}::date[], ${col((r) => r.spend)}::numeric[],
        ${col((r) => r.gmv)}::numeric[]
      ) AS t(plan_id, plan_name, plan_type, product_id, biz_date, spend, gmv)
      ON CONFLICT ("storeId", "planId", "productId", "bizDate") DO UPDATE SET
        "planName" = EXCLUDED."planName", "planType" = EXCLUDED."planType", "spend" = EXCLUDED."spend", "gmv" = EXCLUDED."gmv",
        "sourceBatchId" = EXCLUDED."sourceBatchId", "sourceExportedAt" = EXCLUDED."sourceExportedAt",
        "ruleVersion" = EXCLUDED."ruleVersion", "updatedAt" = now()
      WHERE "promo_daily"."tenantId" = ${scope.tenantId} AND EXCLUDED."sourceExportedAt" >= "promo_daily"."sourceExportedAt"
      RETURNING "bizDate"`;
    for (const r of result) changed.add(r.bizDate.toISOString().slice(0, 10));
  }
  return [...changed].sort();
}
