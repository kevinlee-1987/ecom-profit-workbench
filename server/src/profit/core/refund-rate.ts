import { D } from '../../shared/decimal.js';
import type { RefundRateStats } from './types.js';

/** 商品样本少于这个数时，改用店铺整体退款率（FR-006） */
export const MIN_PRODUCT_SAMPLE = 30;

/**
 * 根据近 30 天订单计算退款率（data-model F）：退款订单数 ÷ 订单数。
 * 调用方负责只传入统计窗口内、已支付的订单；refunded 表示已完成退款（任意退款类型）。
 */
export function refundRateStats(
  productId: string,
  recentOrders: ReadonlyArray<{ productId: string; refunded: boolean }>,
): RefundRateStats {
  const ofProduct = recentOrders.filter((o) => o.productId === productId);
  const rate = (list: ReadonlyArray<{ refunded: boolean }>) =>
    list.length === 0 ? new D(0) : new D(list.filter((o) => o.refunded).length).div(list.length);
  return {
    productRate: ofProduct.length === 0 ? null : rate(ofProduct),
    productSample: ofProduct.length,
    storeRate: rate(recentOrders),
  };
}

/** 选用的退款率：商品样本 ≥ 30 单用商品退款率，否则用店铺退款率 */
export function pickRefundRate(s: RefundRateStats): { rate: InstanceType<typeof D>; scope: 'PRODUCT' | 'STORE'; sample: number } {
  if (s.productRate !== null && s.productSample >= MIN_PRODUCT_SAMPLE) {
    return { rate: s.productRate, scope: 'PRODUCT', sample: s.productSample };
  }
  return { rate: s.storeRate, scope: 'STORE', sample: s.productSample };
}
