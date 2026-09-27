/** 比较列名前的规范化：去掉 BOM 和首尾空格，统一全角括号 */
export function normalizeHeader(h: string): string {
  return h.replace(/^\uFEFF/, '').trim().replace(/（/g, '(').replace(/）/g, ')');
}
