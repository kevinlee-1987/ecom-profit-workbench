import type { Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { ProductDailyRow } from '../core/rows.js';
import type { WriterContext } from '../registry.js';

const CHUNK = 1000;

/**
 * 商品日数据批量写入（003 T050，research R6）：唯一键 (storeId, productId, bizDate)，导出时间较新者为准。
 * 所有语句都带 tenantId 条件。
 * @returns 实际发生写入的 bizDate
 */
export async function upsertProductDaily(tx: Tx, scope: TenantScope, ctx: WriterContext, rows: readonly ProductDailyRow[]): Promise<string[]> {
  const changed = new Set<string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const col = <T>(f: (r: ProductDailyRow) => T) => chunk.map(f);
    const result = await tx.$queryRaw<Array<{ bizDate: Date }>>`
      INSERT INTO "product_daily" (
        "id", "tenantId", "storeId", "platform", "productId", "bizDate", "visitors", "orderBuyers", "paidBuyers", "paidUnits",
        "paidAmount", "sourceBatchId", "sourceExportedAt", "ruleVersion", "updatedAt"
      )
      SELECT
        gen_random_uuid()::text, ${scope.tenantId}, ${ctx.storeId}, ${ctx.platform}, t.product_id, t.biz_date, t.visitors,
        t.order_buyers, t.paid_buyers, t.paid_units, t.paid_amount, ${ctx.batchId}, ${ctx.exportedAt}, ${ctx.ruleVersion}, now()
      FROM UNNEST(
        ${col((r) => r.productId)}::text[], ${col((r) => r.bizDate)}::date[], ${col((r) => r.visitors)}::int[],
        ${col((r) => r.orderBuyers)}::int[], ${col((r) => r.paidBuyers)}::int[], ${col((r) => r.paidUnits)}::int[],
        ${col((r) => r.paidAmount)}::numeric[]
      ) AS t(product_id, biz_date, visitors, order_buyers, paid_buyers, paid_units, paid_amount)
      ON CONFLICT ("storeId", "productId", "bizDate") DO UPDATE SET
        "visitors" = EXCLUDED."visitors", "orderBuyers" = EXCLUDED."orderBuyers", "paidBuyers" = EXCLUDED."paidBuyers",
        "paidUnits" = EXCLUDED."paidUnits", "paidAmount" = EXCLUDED."paidAmount",
        "sourceBatchId" = EXCLUDED."sourceBatchId", "sourceExportedAt" = EXCLUDED."sourceExportedAt",
        "ruleVersion" = EXCLUDED."ruleVersion", "updatedAt" = now()
      WHERE "product_daily"."tenantId" = ${scope.tenantId} AND EXCLUDED."sourceExportedAt" >= "product_daily"."sourceExportedAt"
      RETURNING "bizDate"`;
    for (const r of result) changed.add(r.bizDate.toISOString().slice(0, 10));
  }
  return [...changed].sort();
}
