import { D, type Dec } from '../shared/decimal.js';
import type { DecimalString } from './types.js';

/**
 * 看板上的比率（006 T008、research R9、R10）：分母为 0 时返回 null（页面显示「—」）。
 * 多店、多日合计时先把金额或计数加总再相除，不对各店比率求平均（FR-025）。
 */
type Num = Dec | string | number;

export function ratio(num: Num, den: Num): DecimalString | null {
  const d = new D(den);
  if (d.isZero()) return null;
  return new D(num).div(d).toFixed(8);
}

/** 利润率 = 综合利润 ÷ 计入利润的成交额（成本缺失订单的成交额不计入分母，与 005 一致） */
export const margin = (combinedProfit: Num, costedIncome: Num) => ratio(combinedProfit, costedIncome);
/** 下单转化率 = 下单人数 ÷ 访客数 */
export const orderConv = (orderBuyers: number, visitors: number) => ratio(orderBuyers, visitors);
/** 支付转化率 = 支付人数 ÷ 访客数 */
export const payConv = (paidBuyers: number, visitors: number) => ratio(paidBuyers, visitors);
/** 退款率 = 退款单数 ÷ 支付订单数 */
export const refundRate = (refundOrders: number, paidOrders: number) => ratio(refundOrders, paidOrders);

/** 金额字符串求和，保留 4 位 */
export function sumMoney(list: readonly Num[]): DecimalString {
  return list.reduce<Dec>((a, b) => a.plus(b), new D(0)).toFixed(4);
}
