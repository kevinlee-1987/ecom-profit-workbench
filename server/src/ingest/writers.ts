import type { BillRow, OrderRow, ProductDailyRow, PromoRow } from './core/rows.js';
import type { ReportRegistry, Writer, WriterWarning } from './registry.js';
import { upsertBills } from './repo/bill.sql.js';
import { upsertOrders } from './repo/order.sql.js';
import { upsertProductDaily } from './repo/product.sql.js';
import { upsertPromos } from './repo/promo.sql.js';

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
  // 同一批次合并成一条告警（告警键按 code + 店铺 + 报表类型合并，分开发会被 30 分钟窗口吞掉）
  if (statusUnrec + refundUnrec > 0) {
    const fields = [...(statusUnrec > 0 ? ['orderStatus'] : []), ...(refundUnrec > 0 ? ['refundStatus'] : [])];
    warnings.push({ code: 'UNRECOGNIZED_ENUM', details: { fields, orderStatusRows: statusUnrec, refundStatusRows: refundUnrec } });
  }
  return { changedDates, warnings };
};

export const billWriter: Writer = async (tx, scope, ctx, rows) => {
  const bills = rows as readonly BillRow[];
  const changedDates = await upsertBills(tx, scope, ctx, bills);
  // 告警只带计数，不带原始类型值（单元格原文不进日志）；运营方按 rawTypeUnrecognized 到库里查
  const unrec = bills.filter((b) => b.rawTypeUnrecognized).length;
  const warnings: WriterWarning[] = unrec > 0 ? [{ code: 'UNRECOGNIZED_ENUM', details: { fields: ['billType'], billTypeRows: unrec } }] : [];
  return { changedDates, warnings };
};

export const promoWriter: Writer = async (tx, scope, ctx, rows) => ({
  changedDates: await upsertPromos(tx, scope, ctx, rows as readonly PromoRow[]),
});

export const productWriter: Writer = async (tx, scope, ctx, rows) => ({
  changedDates: await upsertProductDaily(tx, scope, ctx, rows as readonly ProductDailyRow[]),
});

export function registerWriters(registry: ReportRegistry): void {
  registry.registerWriter('ORDER', orderWriter);
  registry.registerWriter('BILL', billWriter);
  registry.registerWriter('PROMO', promoWriter);
  registry.registerWriter('PRODUCT', productWriter);
}
