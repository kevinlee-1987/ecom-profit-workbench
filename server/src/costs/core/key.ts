import type { CostErrorCode, CostKeyScope, Sheet } from './types.js';

export const SCOPE_ALL = '全部店铺';
export const SCOPE_STORE = '仅本店';

export interface KeyCells {
  merchantCode?: string;
  skuId?: string;
  productId?: string;
  /** 「适用范围」列：全部店铺 / 仅本店；空时有商家编码的行按全部店铺 */
  scope?: string;
}

export type KeyResult = { ok: true; key: CostKeyScope } | { ok: false; code: CostErrorCode; field: string };

/**
 * 从模板的一行得出成本记录的键和范围（data-model §3，US1-4、US1-5、US5-3）：
 * - 「按 SKU」页：有商家编码 → MERCHANT_CODE，范围按「适用范围」；只有 SKU ID → SKU_ID，固定为本店，填「全部店铺」报 SCOPE_INVALID
 * - 「按商品」页：PRODUCT_ID，固定为本店
 * - 没有任何键 → KEY_EMPTY
 */
export function deriveKey(sheet: Sheet, row: KeyCells, importStoreId: string): KeyResult {
  const t = (v: string | undefined) => (v ?? '').trim();
  if (sheet === 'PRODUCT') {
    const productId = t(row.productId);
    return productId ? { ok: true, key: { keyType: 'PRODUCT_ID', keyValue: productId, storeId: importStoreId } } : { ok: false, code: 'KEY_EMPTY', field: '商品ID' };
  }
  const scope = t(row.scope);
  if (scope !== '' && scope !== SCOPE_ALL && scope !== SCOPE_STORE) return { ok: false, code: 'SCOPE_INVALID', field: '适用范围' };
  const merchantCode = t(row.merchantCode);
  if (merchantCode) {
    return { ok: true, key: { keyType: 'MERCHANT_CODE', keyValue: merchantCode, storeId: scope === SCOPE_STORE ? importStoreId : null } };
  }
  const skuId = t(row.skuId);
  if (skuId) {
    if (scope === SCOPE_ALL) return { ok: false, code: 'SCOPE_INVALID', field: '适用范围' };
    return { ok: true, key: { keyType: 'SKU_ID', keyValue: skuId, storeId: importStoreId } };
  }
  return { ok: false, code: 'KEY_EMPTY', field: 'SKU ID' };
}
