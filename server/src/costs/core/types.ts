/**
 * 004 成本表的基础类型（data-model §1–§3）。
 * 匹配逻辑只在 005 的 matchCost 中，这里不重复实现（research R4）。
 */
export const KEY_TYPES = ['MERCHANT_CODE', 'SKU_ID', 'PRODUCT_ID'] as const;
export type KeyType = (typeof KEY_TYPES)[number];

/** 生效日期的来源：填写的日期 / 首次录入适用全部历史 / 已有成本时按今天调价（research R3） */
export const DATE_RULES = ['EXPLICIT', 'FIRST_ALL_HISTORY', 'REPRICE_TODAY'] as const;
export type DateRule = (typeof DATE_RULES)[number];

export const IMPORT_ACTIONS = ['NEW', 'CHANGED', 'UNCHANGED', 'ERROR'] as const;
export type ImportAction = (typeof IMPORT_ACTIONS)[number];

export const ERROR_CODES = ['KEY_EMPTY', 'COST_INVALID', 'COST_NEGATIVE', 'DATE_INVALID', 'DUPLICATE_IN_FILE', 'SCOPE_INVALID'] as const;
export type CostErrorCode = (typeof ERROR_CODES)[number];

export const WARNING_CODES = ['ZERO_COST', 'AFFECTS_STORES'] as const;
export type CostWarningCode = (typeof WARNING_CODES)[number];

export interface RowError {
  field: string;
  code: CostErrorCode;
  message: string;
}

export interface RowWarning {
  code: CostWarningCode;
  /** AFFECTS_STORES 时为店铺数 */
  n?: number;
  message: string;
}

/** 适用全部历史的生效日期 */
export const ALL_HISTORY_DATE = '1970-01-01';

export type Sheet = 'SKU' | 'PRODUCT';

/** 成本记录的键 + 范围；storeId 为 null 表示多店共用 */
export interface CostKeyScope {
  keyType: KeyType;
  keyValue: string;
  storeId: string | null;
}

export const keyScopeId = (k: CostKeyScope) => `${k.keyType}|${k.keyValue}|${k.storeId ?? '*'}`;
