import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';

/**
 * 商品漏斗的原始数据（006 T053、research R10）：按 (storeId, productId) 汇总所选范围内的 003 ProductDaily，
 * 以及 003 Order 中按下单日在范围内、refundType 已有值的订单数。
 */
export interface FunnelRaw {
  visitors: number;
  orderBuyers: number;
  paidBuyers: number;
  paidUnits: number;
  paidAmount: string;
}

export async function productDailyTotals(db: Db, scope: TenantScope, storeIds: readonly string[], from: string, to: string): Promise<Map<string, FunnelRaw>> {
  if (storeIds.length === 0) return new Map();
  const rows = await db.productDaily.groupBy({
    by: ['storeId', 'productId'],
    where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] }, bizDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    _sum: { visitors: true, orderBuyers: true, paidBuyers: true, paidUnits: true, paidAmount: true },
  });
  return new Map(
    rows.map((r) => [
      `${r.storeId}|${r.productId}`,
      {
        visitors: r._sum.visitors ?? 0,
        orderBuyers: r._sum.orderBuyers ?? 0,
        paidBuyers: r._sum.paidBuyers ?? 0,
        paidUnits: r._sum.paidUnits ?? 0,
        paidAmount: (r._sum.paidAmount ?? 0).toString(),
      },
    ]),
  );
}

export async function refundOrderCounts(db: Db, scope: TenantScope, storeIds: readonly string[], from: string, to: string): Promise<Map<string, number>> {
  if (storeIds.length === 0) return new Map();
  const rows = await db.order.groupBy({
    by: ['storeId', 'productId'],
    where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] }, refundType: { not: null }, bizDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [`${r.storeId}|${r.productId}`, r._count._all]));
}
