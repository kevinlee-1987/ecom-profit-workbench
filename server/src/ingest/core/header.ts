import type { ColumnDef, HeaderResult, ReportSpec } from './types.js';

/** 表头最多出现在前 20 行（前面可能有说明行） */
export const HEADER_SCAN_ROWS = 20;

/** 比较列名前的规范化：去掉 BOM 和首尾空格，统一全角括号 */
export function normalizeHeader(h: string): string {
  return h.replace(/^\uFEFF/, '').trim().replace(/（/g, '(').replace(/）/g, ')');
}

type Columns = Pick<ReportSpec<unknown>, 'requiredColumns' | 'optionalColumns'>;

function matches(cell: string, col: ColumnDef): boolean {
  const n = normalizeHeader(cell);
  return n !== '' && col.aliases.some((a) => normalizeHeader(a) === n);
}

/**
 * 在前 20 行中定位表头（003 contracts/report-spec.md，不变量 1）：
 * 选命中必需列最多、且命中数 ≥ 必需列数一半的那一行；并列时取靠前的一行。都达不到时 found = false。
 * 缺少部分必需列时仍然 found，由调用方按 missing 判定格式不符。
 */
export function detectHeader(firstRows: readonly string[][], spec: Columns): HeaderResult {
  const required = spec.requiredColumns;
  let best = -1;
  let bestHits = 0;
  firstRows.slice(0, HEADER_SCAN_ROWS).forEach((row, i) => {
    const hits = required.filter((col) => row.some((cell) => matches(cell, col))).length;
    if (hits > bestHits) {
      best = i;
      bestHits = hits;
    }
  });
  if (best < 0 || bestHits * 2 < required.length) return { found: false };

  const header = firstRows[best] ?? [];
  const columnMap = new Map<string, number>();
  const all = [...required, ...spec.optionalColumns];
  for (const col of all) {
    const idx = header.findIndex((cell) => matches(cell, col));
    if (idx >= 0 && !columnMap.has(col.field)) columnMap.set(col.field, idx);
  }
  const missing = required.filter((c) => !columnMap.has(c.field)).map((c) => c.field);
  const unknown = header
    .map((cell) => normalizeHeader(cell))
    .filter((cell) => cell !== '' && !all.some((col) => col.aliases.some((a) => normalizeHeader(a) === cell)));
  return { found: true, headerIndex: best, header: header.map(normalizeHeader), columnMap, missing, unknown };
}

/** ID 类列在表头中的位置，个人信息内容检测跳过这些列（research R5） */
export function idColumnIndexes(spec: Columns, columnMap: ReadonlyMap<string, number>): Set<number> {
  const out = new Set<number>();
  for (const col of [...spec.requiredColumns, ...spec.optionalColumns]) {
    const idx = columnMap.get(col.field);
    if (col.isId && idx !== undefined) out.add(idx);
  }
  return out;
}
