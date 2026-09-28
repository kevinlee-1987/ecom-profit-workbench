import type { Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { OrderRow } from '../core/rows.js';
import type { WriterContext } from '../registry.js';

const CHUNK = 1000;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * 订单批量写入（003 T035，research R6）：UNNEST 批量 upsert，唯一键 (storeId, orderNo, lineNo)（009：子订单号，拼多多为空字符串）；
 * 只有导出时间不早于已有记录时才覆盖（「较新者为准」，上传顺序不影响最终结果，SC-005）。
 * 所有语句都带 tenantId 条件（raw SQL 不经过 Prisma 租户守卫，由 T029 的跨租户测试覆盖）。
 * @returns 实际发生写入的 bizDate（用于 ingest.completed 的日期范围，FR-018）
 */
export async function upsertOrders(tx: Tx, scope: TenantScope, ctx: WriterContext, rows: readonly OrderRow[]): Promise<string[]> {
  const changed = new Set<string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const col = <T>(f: (r: OrderRow) => T) => chunk.map(f);
    const result = await tx.$queryRaw<Array<{ bizDate: Date }>>`
      INSERT INTO "orders" (
        "id", "tenantId", "storeId", "platform", "orderNo", "lineNo", "orderedAt", "paidAt", "shippedAt", "receivedAt", "receivedAtSource",
        "productId", "skuId", "merchantCode", "categoryId", "productName", "skuSpec", "quantity", "sellerIncome", "province",
        "rawStatus", "orderStatusUnrecognized", "rawRefundStatus", "refundType", "refundAmount", "refundedAt", "goodsReturned",
        "refundStatusUnrecognized", "bizDate", "sourceBatchId", "sourceExportedAt", "ruleVersion", "updatedAt"
      )
      SELECT
        gen_random_uuid()::text, ${scope.tenantId}, ${ctx.storeId}, ${ctx.platform}, t.order_no, t.line_no, t.ordered_at, t.paid_at, t.shipped_at,
        t.received_at, t.received_at_source, t.product_id, t.sku_id, t.merchant_code, t.category_id, t.product_name, t.sku_spec,
        t.quantity, t.seller_income, t.province, t.raw_status, t.status_unrec, t.raw_refund_status, t.refund_type::"RefundType",
        t.refund_amount, t.refunded_at, t.goods_returned, t.refund_unrec, t.biz_date,
        ${ctx.batchId}, ${ctx.exportedAt}, ${ctx.ruleVersion}, now()
      FROM UNNEST(
        ${col((r) => r.orderNo)}::text[], ${col((r) => r.lineNo ?? '')}::text[], ${col((r) => iso(r.orderedAt))}::timestamptz[], ${col((r) => iso(r.paidAt))}::timestamptz[],
        ${col((r) => iso(r.shippedAt))}::timestamptz[], ${col((r) => iso(r.receivedAt))}::timestamptz[],
        ${col((r) => r.receivedAtSource)}::text[], ${col((r) => r.productId)}::text[], ${col((r) => r.skuId)}::text[],
        ${col((r) => r.merchantCode)}::text[], ${col((r) => r.categoryId)}::text[], ${col((r) => r.productName)}::text[],
        ${col((r) => r.skuSpec)}::text[], ${col((r) => r.quantity)}::int[], ${col((r) => r.sellerIncome)}::numeric[],
        ${col((r) => r.province)}::text[], ${col((r) => r.rawStatus)}::text[], ${col((r) => r.orderStatusUnrecognized)}::boolean[],
        ${col((r) => r.rawRefundStatus)}::text[], ${col((r) => r.refundType)}::text[], ${col((r) => r.refundAmount)}::numeric[],
        ${col((r) => iso(r.refundedAt))}::timestamptz[], ${col((r) => r.goodsReturned)}::boolean[],
        ${col((r) => r.refundStatusUnrecognized)}::boolean[], ${col((r) => r.bizDate)}::date[]
      ) AS t(order_no, line_no, ordered_at, paid_at, shipped_at, received_at, received_at_source, product_id, sku_id, merchant_code,
             category_id, product_name, sku_spec, quantity, seller_income, province, raw_status, status_unrec, raw_refund_status,
             refund_type, refund_amount, refunded_at, goods_returned, refund_unrec, biz_date)
      ON CONFLICT ("storeId", "orderNo", "lineNo") DO UPDATE SET
        "orderedAt" = EXCLUDED."orderedAt", "paidAt" = EXCLUDED."paidAt", "shippedAt" = EXCLUDED."shippedAt",
        "receivedAt" = EXCLUDED."receivedAt", "receivedAtSource" = EXCLUDED."receivedAtSource", "productId" = EXCLUDED."productId",
        "skuId" = EXCLUDED."skuId", "merchantCode" = EXCLUDED."merchantCode", "categoryId" = EXCLUDED."categoryId",
        "productName" = EXCLUDED."productName", "skuSpec" = EXCLUDED."skuSpec", "quantity" = EXCLUDED."quantity",
        "sellerIncome" = EXCLUDED."sellerIncome", "province" = EXCLUDED."province", "rawStatus" = EXCLUDED."rawStatus",
        "orderStatusUnrecognized" = EXCLUDED."orderStatusUnrecognized", "rawRefundStatus" = EXCLUDED."rawRefundStatus",
        "refundType" = EXCLUDED."refundType", "refundAmount" = EXCLUDED."refundAmount", "refundedAt" = EXCLUDED."refundedAt",
        "goodsReturned" = EXCLUDED."goodsReturned", "refundStatusUnrecognized" = EXCLUDED."refundStatusUnrecognized",
        "bizDate" = EXCLUDED."bizDate", "sourceBatchId" = EXCLUDED."sourceBatchId",
        "sourceExportedAt" = EXCLUDED."sourceExportedAt", "ruleVersion" = EXCLUDED."ruleVersion", "updatedAt" = now()
      WHERE "orders"."tenantId" = ${scope.tenantId} AND EXCLUDED."sourceExportedAt" >= "orders"."sourceExportedAt"
      RETURNING "bizDate"`;
    for (const r of result) changed.add(r.bizDate.toISOString().slice(0, 10));
  }
  return [...changed].sort();
}
