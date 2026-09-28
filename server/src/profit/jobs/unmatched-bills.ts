import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { profitPlatform } from '../platforms.js';
import type { StoreProfile } from './guard.js';

const shanghaiDate = (d: Date) => new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

/**
 * 对账范围内的账单流水（005 T059）：返回匹配到的订单所在的下单日（需要重算），
 * 并把没有订单号、或订单号匹配不到订单的流水写入 UnmatchedBillFlow（FR-015，计入店铺层面其他费用）。
 * 以前未匹配、现在订单到了的流水会从 UnmatchedBillFlow 中删除。
 * @param from、to 流水发生日（Asia/Shanghai）范围，含两端
 */
export async function reconcileRange(db: Db, scope: TenantScope, storeId: string, store: StoreProfile, from: string, to: string): Promise<{ orderDates: string[]; unmatchedDates: string[] }> {
  const start = new Date(`${from}T00:00:00+08:00`);
  const end = new Date(new Date(`${to}T00:00:00+08:00`).getTime() + 86_400_000);
  const flows = await db.billFlow.findMany({ where: { tenantId: scope.tenantId, storeId, occurredAt: { gte: start, lt: end } } });
  if (flows.length === 0) return { orderDates: [], unmatchedDates: [] };

  const orderNos = [...new Set(flows.flatMap((f) => (f.orderNo ? [f.orderNo] : [])))];
  const orders = await db.order.findMany({
    where: { tenantId: scope.tenantId, storeId, orderNo: { in: orderNos }, paidAt: { not: null } },
    select: { orderNo: true, bizDate: true },
  });
  const orderDate = new Map(orders.map((o) => [o.orderNo, o.bizDate.toISOString().slice(0, 10)]));

  const platform = profitPlatform(store.platform, store.shopType);
  const unmatched = flows.filter((f) => !f.orderNo || !orderDate.has(f.orderNo));
  const matched = flows.filter((f) => f.orderNo && orderDate.has(f.orderNo));
  const unmatchedDates = new Set<string>();
  await db.$transaction([
    db.unmatchedBillFlow.deleteMany({ where: { tenantId: scope.tenantId, billFlowId: { in: matched.map((f) => f.id) } } }),
    ...unmatched.map((f) => {
      const bizDate = shanghaiDate(f.occurredAt);
      unmatchedDates.add(bizDate);
      const data = { feeKind: platform.mapBillType(f.rawType).feeKind, amount: f.amount.toFixed(4), bizDate: new Date(`${bizDate}T00:00:00Z`) };
      return db.unmatchedBillFlow.upsert({
        where: { tenantId_billFlowId: { tenantId: scope.tenantId, billFlowId: f.id } },
        create: { tenantId: scope.tenantId, storeId, billFlowId: f.id, ...data },
        update: data,
      });
    }),
  ]);
  for (const f of matched) unmatchedDates.add(shanghaiDate(f.occurredAt));
  return { orderDates: [...new Set(matched.map((f) => orderDate.get(f.orderNo as string) as string))], unmatchedDates: [...unmatchedDates] };
}
