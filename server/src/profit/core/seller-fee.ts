import { D, type Dec } from '../../shared/decimal.js';
import type { SellerFeeInput, SellerFeeRow } from './schemas.js';

export interface ResolvedField {
  value: Dec;
  /** PRODUCT：商品覆盖行；STORE：店铺默认行；NONE：店铺没有任何配置，按兜底值处理 */
  scope: 'PRODUCT' | 'STORE' | 'NONE';
  rowId: string | null;
}

export interface ResolvedSellerFee {
  configured: boolean;
  waybillPerOrder: ResolvedField;
  packagingPerUnit: ResolvedField;
  returnRecoveryRatio: ResolvedField;
}

/** 店铺没有任何配置时的兜底值：面单、包材按 0（看板提示「未设置，利润偏高」），可回收比例按 1（data-model B2） */
const FALLBACK = {
  waybillPerOrder: new D(0),
  packagingPerUnit: new D(0),
  returnRecoveryRatio: new D(1),
} as const;

/**
 * 取某商品在某时刻生效的卖家费用配置：商品覆盖行的字段为空时，逐字段回退到店铺默认值（data-model B2）。
 */
export function resolveSellerFee(cfg: SellerFeeInput, productId: string, at: Date): ResolvedSellerFee {
  const t = at.getTime();
  const effective = cfg.rows.filter((r) => r.effectiveFrom.getTime() <= t);
  const storeRow = latest(effective.filter((r) => !r.productId));
  const productRow = latest(effective.filter((r) => r.productId === productId));

  const field = (name: keyof typeof FALLBACK): ResolvedField => {
    const fromProduct = productRow?.[name];
    if (fromProduct !== null && fromProduct !== undefined && productRow) {
      return { value: fromProduct, scope: 'PRODUCT', rowId: productRow.id };
    }
    const fromStore = storeRow?.[name];
    if (fromStore !== null && fromStore !== undefined && storeRow) {
      return { value: fromStore, scope: 'STORE', rowId: storeRow.id };
    }
    return { value: FALLBACK[name], scope: 'NONE', rowId: null };
  };

  return {
    configured: storeRow !== null,
    waybillPerOrder: field('waybillPerOrder'),
    packagingPerUnit: field('packagingPerUnit'),
    returnRecoveryRatio: field('returnRecoveryRatio'),
  };
}

function latest(list: readonly SellerFeeRow[]): SellerFeeRow | null {
  let best: SellerFeeRow | null = null;
  for (const r of list) {
    if (!best || r.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = r;
  }
  return best;
}
