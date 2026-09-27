import { D, largestRemainder, type Dec } from '../../shared/decimal.js';

/**
 * 把一个商品当日的推广花费按订单收入比例分摊到订单（FR-007），最大余数法，最小单位 0.0001。
 * 当日没有订单（或收入全为 0）时，全部作为未分摊推广费，计入店铺层面，不丢失（不变量 1）。
 * 已冲回导致收入为负的订单按 0 参与分摊。
 */
export function allocatePromo(
  spend: Dec,
  orders: ReadonlyArray<{ orderId: string; income: Dec }>,
): { allocations: Map<string, Dec>; unallocated: Dec } {
  const weights = orders.map((o) => D.max(o.income, 0));
  const { parts, unallocated } = largestRemainder(spend, weights);
  const allocations = new Map<string, Dec>();
  orders.forEach((o, i) => allocations.set(o.orderId, parts[i] ?? new D(0)));
  return { allocations, unallocated };
}
