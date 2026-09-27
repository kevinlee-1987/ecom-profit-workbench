import { describe, expect, it } from 'vitest';
import { deriveKey } from '../../../src/costs/core/key.js';

describe('成本键与适用范围（004 T009）', () => {
  it('US1-4：有商家编码时以商家编码为键；全部店铺 → 共用，仅本店 → 本店', () => {
    expect(deriveKey('SKU', { merchantCode: ' MC-1 ', skuId: 'K1', scope: '全部店铺' }, 's1')).toEqual({
      ok: true,
      key: { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', storeId: null },
    });
    expect(deriveKey('SKU', { merchantCode: 'MC-1', scope: '仅本店' }, 's1')).toEqual({ ok: true, key: { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', storeId: 's1' } });
    expect(deriveKey('SKU', { merchantCode: 'MC-1', scope: '' }, 's1')).toMatchObject({ key: { storeId: null } });
  });
  it('US1-5：只有 SKU ID 时键为 SKU ID，固定本店；US5-3：填全部店铺报 SCOPE_INVALID', () => {
    expect(deriveKey('SKU', { skuId: 'K1', scope: '仅本店' }, 's1')).toEqual({ ok: true, key: { keyType: 'SKU_ID', keyValue: 'K1', storeId: 's1' } });
    expect(deriveKey('SKU', { skuId: 'K1', scope: '全部店铺' }, 's1')).toEqual({ ok: false, code: 'SCOPE_INVALID', field: '适用范围' });
  });
  it('「按商品」页的键为商品 ID；没有键 KEY_EMPTY；范围值不认识 SCOPE_INVALID', () => {
    expect(deriveKey('PRODUCT', { productId: 'P1' }, 's1')).toEqual({ ok: true, key: { keyType: 'PRODUCT_ID', keyValue: 'P1', storeId: 's1' } });
    expect(deriveKey('PRODUCT', {}, 's1')).toMatchObject({ ok: false, code: 'KEY_EMPTY' });
    expect(deriveKey('SKU', { scope: '仅本店' }, 's1')).toMatchObject({ ok: false, code: 'KEY_EMPTY' });
    expect(deriveKey('SKU', { merchantCode: 'MC', scope: '部分店铺' }, 's1')).toMatchObject({ ok: false, code: 'SCOPE_INVALID' });
  });
});
