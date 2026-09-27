import type { OrderRow } from './core/rows.js';
import type { ReportRegistry, Writer, WriterWarning } from './registry.js';
import { upsertOrders } from './repo/order.sql.js';

/**
 * 按报表类型注册写入器（003 T024）。各故事分别注册自己的写入器：
 * ORDER（T036）、BILL / PROMO（T047）、PRODUCT（T050）。
 */
export const orderWriter: Writer = async (tx, scope, ctx, rows) => {
  const orders = rows as readonly OrderRow[];
  const changedDates = await upsertOrders(tx, scope, ctx, orders);
  const warnings: WriterWarning[] = [];
  const statusUnrec = orders.filter((o) => o.orderStatusUnrecognized).length;
  const refundUnrec = orders.filter((o) => o.refundStatusUnrecognized).length;
  if (statusUnrec > 0) warnings.push({ code: 'UNRECOGNIZED_ENUM', details: { field: 'orderStatus', rows: statusUnrec } });
  if (refundUnrec > 0) warnings.push({ code: 'UNRECOGNIZED_ENUM', details: { field: 'refundStatus', rows: refundUnrec } });
  return { changedDates, warnings };
};

export function registerWriters(registry: ReportRegistry): void {
  registry.registerWriter('ORDER', orderWriter);
}
