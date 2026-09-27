import type { CostRecordInput, OrderInput } from './schemas.js';

type CostKey = CostRecordInput['keyType'];

/**
 * 按 商家编码 > SKU ID > 商品 ID 的顺序匹配成本（FR-002）。
 * - 同一个键下，店铺级成本优先于跨店通用成本
 * - 只取下单时刻已经生效的成本中，生效时间最近的一条
 * - SKU ID 和商品 ID 的成本一定是店铺级的，只匹配本店铺
 */
export function matchCost(
  o: Pick<OrderInput, 'storeId' | 'merchantCode' | 'skuId' | 'productId' | 'orderedAt'>,
  costs: readonly CostRecordInput[],
): CostRecordInput | null {
  const keys: Array<[CostKey, string | null | undefined]> = [
    ['MERCHANT_CODE', o.merchantCode],
    ['SKU_ID', o.skuId],
    ['PRODUCT_ID', o.productId],
  ];
  const at = o.orderedAt.getTime();

  for (const [keyType, keyValue] of keys) {
    if (!keyValue) continue;
    const effective = costs.filter(
      (c) =>
        c.keyType === keyType &&
        c.keyValue === keyValue &&
        c.effectiveFrom.getTime() <= at &&
        (c.storeId === o.storeId || (keyType === 'MERCHANT_CODE' && !c.storeId)),
    );
    const storeLevel = latest(effective.filter((c) => c.storeId === o.storeId));
    if (storeLevel) return storeLevel;
    const shared = latest(effective.filter((c) => !c.storeId));
    if (shared) return shared;
  }
  return null;
}

function latest(list: readonly CostRecordInput[]): CostRecordInput | null {
  let best: CostRecordInput | null = null;
  for (const c of list) {
    if (!best || c.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = c;
  }
  return best;
}
