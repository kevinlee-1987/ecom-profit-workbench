import { D, sum, type Dec } from '../../shared/decimal.js';
import type { BreakevenFlag } from './types.js';

export interface SkuBreakevenDetail {
  skuId: string;
  income: string;
  prePromoProfit: string;
  margin: string | null;
}

export interface ProductBreakevenResult {
  margin: Dec | null;
  breakevenRoi: Dec | null;
  flag: BreakevenFlag;
  skuDetail: SkuBreakevenDetail[];
}

/**
 * 商品保本 ROI（FR-009、FR-010、research R8）。
 * rows 只包含统计窗口内有成本的订单；推广前利润率 = Σ推广前利润 ÷ Σ成交收入，天然按 SKU 成交额加权。
 * 保本 ROI = 1 ÷ 推广前利润率；利润率 ≤ 0 时不推广也亏损，不给出保本 ROI。
 */
export function productBreakeven(
  rows: ReadonlyArray<{ skuId: string; income: Dec; prePromoProfit: Dec }>,
): ProductBreakevenResult {
  const bySku = new Map<string, { income: Dec; profit: Dec }>();
  for (const r of rows) {
    const acc = bySku.get(r.skuId) ?? { income: new D(0), profit: new D(0) };
    bySku.set(r.skuId, { income: acc.income.plus(r.income), profit: acc.profit.plus(r.prePromoProfit) });
  }
  const skuDetail = [...bySku.entries()].map(([skuId, v]) => ({
    skuId,
    income: v.income.toString(),
    prePromoProfit: v.profit.toString(),
    margin: v.income.isZero() ? null : v.profit.div(v.income).toString(),
  }));

  const income = sum(rows.map((r) => r.income));
  if (rows.length === 0 || income.lte(0)) {
    return { margin: null, breakevenRoi: null, flag: 'INSUFFICIENT_DATA', skuDetail };
  }
  const margin = sum(rows.map((r) => r.prePromoProfit)).div(income);
  if (margin.lte(0)) {
    return { margin, breakevenRoi: null, flag: 'LOSS_WITHOUT_PROMO', skuDetail };
  }
  return { margin, breakevenRoi: new D(1).div(margin), flag: 'OK', skuDetail };
}
