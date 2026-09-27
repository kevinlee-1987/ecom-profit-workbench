import { z } from 'zod';
import type { Db } from '../../shared/db.js';
import { tenantScope } from '../../shared/tenant/scope.js';

const ingestCompleted = z.object({
  tenantId: z.string().min(1),
  storeId: z.string().min(1),
  kind: z.string(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/**
 * SKU 目录增量刷新（004 T017，research R6）：订单入库后，从 003 的 orders 表中按受影响日期范围汇总 SKU，
 * upsert 到 SkuCatalog。商品名、规格、商家编码取最新一笔订单的值（为空时保留原值），firstSeenAt / lastSeenAt 取最早 / 最晚下单时间。
 * 商品数据（PRODUCT）没有 SKU 维度，模板的「按商品」页直接合并 ProductDaily，这里不处理。
 */
export async function refreshCatalog(db: Db, payload: unknown): Promise<number> {
  const p = ingestCompleted.parse(payload);
  if (p.kind !== 'ORDER') return 0;
  const scope = tenantScope(p.tenantId);
  return db.$executeRaw`
    INSERT INTO "SkuCatalog" ("id", "tenantId", "storeId", "productId", "skuId", "merchantCode", "productName", "skuSpec", "firstSeenAt", "lastSeenAt")
    SELECT gen_random_uuid()::text, t."tenantId", t."storeId", t."productId", t."skuId", t."merchantCode", t."productName", t."skuSpec", t.first_at, t.last_at
    FROM (
      SELECT DISTINCT ON ("skuId") "tenantId", "storeId", "skuId", "productId", "merchantCode", "productName", "skuSpec",
             min("orderedAt") OVER (PARTITION BY "skuId") AS first_at, max("orderedAt") OVER (PARTITION BY "skuId") AS last_at
      FROM "orders"
      WHERE "tenantId" = ${scope.tenantId} AND "storeId" = ${p.storeId}
        AND "bizDate" BETWEEN ${p.dateFrom}::date AND ${p.dateTo}::date
      ORDER BY "skuId", "orderedAt" DESC
    ) t
    ON CONFLICT ("tenantId", "storeId", "skuId") DO UPDATE SET
      "productId" = CASE WHEN EXCLUDED."lastSeenAt" >= "SkuCatalog"."lastSeenAt" THEN EXCLUDED."productId" ELSE "SkuCatalog"."productId" END,
      "merchantCode" = CASE WHEN EXCLUDED."lastSeenAt" >= "SkuCatalog"."lastSeenAt" THEN COALESCE(EXCLUDED."merchantCode", "SkuCatalog"."merchantCode") ELSE COALESCE("SkuCatalog"."merchantCode", EXCLUDED."merchantCode") END,
      "productName" = CASE WHEN EXCLUDED."lastSeenAt" >= "SkuCatalog"."lastSeenAt" THEN COALESCE(EXCLUDED."productName", "SkuCatalog"."productName") ELSE COALESCE("SkuCatalog"."productName", EXCLUDED."productName") END,
      "skuSpec" = CASE WHEN EXCLUDED."lastSeenAt" >= "SkuCatalog"."lastSeenAt" THEN COALESCE(EXCLUDED."skuSpec", "SkuCatalog"."skuSpec") ELSE COALESCE("SkuCatalog"."skuSpec", EXCLUDED."skuSpec") END,
      "firstSeenAt" = LEAST("SkuCatalog"."firstSeenAt", EXCLUDED."firstSeenAt"),
      "lastSeenAt" = GREATEST("SkuCatalog"."lastSeenAt", EXCLUDED."lastSeenAt")
    WHERE "SkuCatalog"."tenantId" = ${scope.tenantId}`;
}
