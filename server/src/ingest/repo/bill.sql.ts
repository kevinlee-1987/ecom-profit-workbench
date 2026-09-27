import type { Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { BillRow } from '../core/rows.js';
import type { WriterContext } from '../registry.js';

const CHUNK = 1000;

/**
 * 账单流水批量写入（003 T047，research R6）：唯一键 (storeId, flowNo)，导出时间较新者为准。
 * 所有语句都带 tenantId 条件（raw SQL 不经过 Prisma 租户守卫）。
 * @returns 实际发生写入的 bizDate
 */
export async function upsertBills(tx: Tx, scope: TenantScope, ctx: WriterContext, rows: readonly BillRow[]): Promise<string[]> {
  const changed = new Set<string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const col = <T>(f: (r: BillRow) => T) => chunk.map(f);
    const result = await tx.$queryRaw<Array<{ bizDate: Date }>>`
      INSERT INTO "bill_flows" (
        "id", "tenantId", "storeId", "platform", "flowNo", "orderNo", "rawType", "rawTypeUnrecognized", "amount",
        "occurredAt", "bizDate", "sourceBatchId", "sourceExportedAt", "ruleVersion", "updatedAt"
      )
      SELECT
        gen_random_uuid()::text, ${scope.tenantId}, ${ctx.storeId}, ${ctx.platform}, t.flow_no, t.order_no, t.raw_type, t.unrec,
        t.amount, t.occurred_at, t.biz_date, ${ctx.batchId}, ${ctx.exportedAt}, ${ctx.ruleVersion}, now()
      FROM UNNEST(
        ${col((r) => r.flowNo)}::text[], ${col((r) => r.orderNo)}::text[], ${col((r) => r.rawType)}::text[],
        ${col((r) => r.rawTypeUnrecognized)}::boolean[], ${col((r) => r.amount)}::numeric[],
        ${col((r) => r.occurredAt.toISOString())}::timestamptz[], ${col((r) => r.bizDate)}::date[]
      ) AS t(flow_no, order_no, raw_type, unrec, amount, occurred_at, biz_date)
      ON CONFLICT ("storeId", "flowNo") DO UPDATE SET
        "orderNo" = EXCLUDED."orderNo", "rawType" = EXCLUDED."rawType", "rawTypeUnrecognized" = EXCLUDED."rawTypeUnrecognized",
        "amount" = EXCLUDED."amount", "occurredAt" = EXCLUDED."occurredAt", "bizDate" = EXCLUDED."bizDate",
        "sourceBatchId" = EXCLUDED."sourceBatchId", "sourceExportedAt" = EXCLUDED."sourceExportedAt",
        "ruleVersion" = EXCLUDED."ruleVersion", "updatedAt" = now()
      WHERE "bill_flows"."tenantId" = ${scope.tenantId} AND EXCLUDED."sourceExportedAt" >= "bill_flows"."sourceExportedAt"
      RETURNING "bizDate"`;
    for (const r of result) changed.add(r.bizDate.toISOString().slice(0, 10));
  }
  return [...changed].sort();
}
