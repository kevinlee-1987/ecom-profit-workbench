import type { CostErrorCode, CostWarningCode } from './types.js';

/** 把错误码和警告翻译成卖家能看懂的中文（004 SC-006），带行号和列名 */
const ERROR_TEXT: Record<CostErrorCode, string> = {
  KEY_EMPTY: 'SKU ID 和商家编码至少要填一个',
  COST_INVALID: '不是有效的金额，请填数字（最多 4 位小数）',
  COST_NEGATIVE: '不能为负数',
  DATE_INVALID: '日期格式不对，请填 YYYY-MM-DD，例如 2026-09-01',
  DUPLICATE_IN_FILE: '文件中有另一行的商品、适用范围和生效日期与这一行相同，请只保留一行',
  SCOPE_INVALID: '没有商家编码的行只能选「仅本店」；适用范围只能是「全部店铺」或「仅本店」',
};

export function errorMessage(rowNumber: number, field: string, code: CostErrorCode): string {
  const text = code === 'KEY_EMPTY' && field === '商品ID' ? '商品ID 不能为空' : ERROR_TEXT[code];
  return `第 ${rowNumber} 行『${field}』：${text}`;
}

export function warningMessage(code: CostWarningCode, n?: number): string {
  if (code === 'ZERO_COST') return '单件成本为 0，请确认是否填错';
  return `这是多店共用成本，将影响 ${n ?? 0} 个店铺`;
}
