import type { Sheet } from './types.js';

/**
 * 成本模板格式契约（specs/004-cost-table/contracts/template-format.md）。改动时必须同时修改契约文档。
 * 解析只按列名识别，不依赖列顺序；未知列一律忽略。
 */
export const SHEET_GUIDE = '填写说明';
export const SHEET_NAMES: Record<Sheet, string> = { SKU: '按 SKU', PRODUCT: '按商品' };

export const COL = {
  productName: '商品名称',
  skuSpec: '规格',
  productId: '商品ID',
  skuId: 'SKU ID',
  merchantCode: '商家编码',
  scope: '适用范围',
  unitCost: '单件成本',
  effectiveFrom: '生效日期',
} as const;
export type ColField = keyof typeof COL;

export const SHEET_COLUMNS: Record<Sheet, readonly ColField[]> = {
  SKU: ['productName', 'skuSpec', 'productId', 'skuId', 'merchantCode', 'scope', 'unitCost', 'effectiveFrom'],
  PRODUCT: ['productName', 'productId', 'unitCost', 'effectiveFrom'],
};

export const REQUIRED_COLUMNS: Record<Sheet, readonly ColField[]> = {
  SKU: ['skuId', 'merchantCode', 'scope', 'unitCost'],
  PRODUCT: ['productId', 'unitCost'],
};

/** 列名比较前去掉空白（JS 的 \s 已包含全角空格） */
const norm = (s: string) => s.replace(/\s/g, '');

/** 在表头行中找出各列的位置；返回缺少的必需列（列名原文） */
export function mapColumns(sheet: Sheet, header: readonly string[]): { index: Partial<Record<ColField, number>>; missing: string[] } {
  const index: Partial<Record<ColField, number>> = {};
  header.forEach((h, i) => {
    const f = SHEET_COLUMNS[sheet].find((c) => norm(COL[c]) === norm(h));
    if (f && index[f] === undefined) index[f] = i;
  });
  const missing = REQUIRED_COLUMNS[sheet].filter((f) => index[f] === undefined).map((f) => `${SHEET_NAMES[sheet]}：${COL[f]}`);
  return { index, missing };
}

export const GUIDE_TEXT: readonly string[] = [
  '成本表填写说明',
  '',
  '1. 单件成本：填数字，≥ 0，「元」「元/件」可以写也可以不写。「单件成本」为空的行会直接跳过，可以只填一部分。',
  '2. 生效日期：格式 YYYY-MM-DD。不填时：这个商品还没有任何成本 → 适用全部历史订单；已经有成本 → 从导入当天起按新成本计算（今天调价）。',
  '3. 适用范围：「全部店铺」表示多店共用这条成本，只录一次；「仅本店」只对当前店铺生效，优先于共用成本。没有商家编码的行只能选「仅本店」。',
  '4. 商品级成本（「按商品」页）：该商品下所有 SKU 共用，只在 SKU 没有自己的成本时才生效。',
  '5. 调价和修正：填一个新的生效日期就是调价，之前的订单不受影响；填的生效日期与已有记录相同，就是修正那条记录，会重算它生效期间的历史订单。预览中这类行标为「变更」，并同时显示原成本和新成本。',
];
