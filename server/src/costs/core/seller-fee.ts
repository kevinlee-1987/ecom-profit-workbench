import type { Dec } from '../../shared/decimal.js';

/**
 * 卖家费用配置的行值（004 data-model §4）：金额与比率为 Decimal，商品覆盖行的字段可以为空（沿用店铺默认值）。
 */
export interface FeeValues {
  waybillPerOrder: Dec | null;
  packagingPerUnit: Dec | null;
  returnRecoveryRatio: Dec | null;
}

export const FEE_FIELDS = ['waybillPerOrder', 'packagingPerUnit', 'returnRecoveryRatio'] as const;
export type FeeField = (typeof FEE_FIELDS)[number];

/** config.changed.fields 中的名称（004 contracts/events.md） */
export const EVENT_FIELD: Record<FeeField, 'waybill' | 'packaging' | 'returnRecovery'> = {
  waybillPerOrder: 'waybill',
  packagingPerUnit: 'packaging',
  returnRecoveryRatio: 'returnRecovery',
};

/** 本次写入：字段缺省（undefined）表示沿用上一行；null 表示清空（商品覆盖行回退到店铺默认值） */
export type FeeInput = { [K in FeeField]?: Dec | null };

/**
 * 算出新一行的值，以及相对上一行（同一范围里当时生效的那行）改了哪些字段（004 T036）：
 * - 没传的字段从上一行复制；上一行也没有时为空
 * - 店铺默认行三个字段都必须有值，否则返回 missing
 */
export function nextFeeRow(prev: FeeValues | null, input: FeeInput, storeDefault: boolean): { values: FeeValues; changed: FeeField[]; missing: FeeField[] } {
  const values = {} as FeeValues;
  for (const f of FEE_FIELDS) {
    const v = input[f];
    values[f] = v === undefined ? (prev?.[f] ?? null) : v;
  }
  const changed = FEE_FIELDS.filter((f) => {
    const a = prev?.[f] ?? null;
    const b = values[f];
    return a === null || b === null ? a !== b : !a.eq(b);
  });
  const missing = storeDefault ? FEE_FIELDS.filter((f) => values[f] === null) : [];
  return { values, changed, missing };
}
