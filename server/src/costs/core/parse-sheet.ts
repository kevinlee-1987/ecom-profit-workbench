import { parseEffectiveDate, parseUnitCost } from './cell.js';
import { deriveKey } from './key.js';
import { errorMessage } from './messages.js';
import type { ParsedRow } from './preview.js';
import { COL, mapColumns, type ColField } from './template-columns.js';
import type { RowError, Sheet } from './types.js';

/** 表头在前几行中查找（模板的表头在第 1 行；卖家可能在上面加了说明） */
const HEADER_SCAN_ROWS = 10;

export type SheetParse = { ok: true; rows: ParsedRow[] } | { ok: false; missing: string[] };

/**
 * 解析成本模板的一页（004 T021 第 2–3 步）：按列名识别表头，缺必需列时返回 missing；
 * 「单件成本」为空的行跳过（不算错误）；未知列一律丢弃。行号与文件一致（从 1 开始）。
 */
export function parseSheet(sheet: Sheet, rows: readonly string[][], importStoreId: string): SheetParse {
  let headerIdx = -1;
  let best: ReturnType<typeof mapColumns> | null = null;
  for (let i = 0; i < Math.min(rows.length, HEADER_SCAN_ROWS); i++) {
    const m = mapColumns(sheet, rows[i] ?? []);
    if (m.index.unitCost !== undefined) {
      headerIdx = i;
      best = m;
      break;
    }
  }
  if (!best) return { ok: false, missing: mapColumns(sheet, []).missing };
  if (best.missing.length > 0) return { ok: false, missing: best.missing };
  const index = best.index;
  const cell = (row: readonly string[], f: ColField) => {
    const i = index[f];
    return i === undefined ? '' : (row[i] ?? '').trim();
  };

  const out: ParsedRow[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rowNumber = i + 1;
    const rawCost = cell(row, 'unitCost');
    if (rawCost === '') continue;

    const errors: RowError[] = [];
    const err = (field: string, code: RowError['code']) => errors.push({ field, code, message: errorMessage(rowNumber, field, code) });

    const key = deriveKey(sheet, { merchantCode: cell(row, 'merchantCode'), skuId: cell(row, 'skuId'), productId: cell(row, 'productId'), scope: cell(row, 'scope') }, importStoreId);
    if (!key.ok) err(key.field, key.code);

    const cost = parseUnitCost(rawCost);
    if (!cost.ok) err(COL.unitCost, cost.code);

    const rawDate = cell(row, 'effectiveFrom');
    let effectiveFrom: string | null = null;
    if (rawDate !== '') {
      const d = parseEffectiveDate(rawDate);
      if (d.ok) effectiveFrom = d.value;
      else err(COL.effectiveFrom, d.code);
    }

    out.push({
      sheet,
      rowNumber,
      key: key.ok ? key.key : null,
      unitCost: cost.ok ? cost.value : null,
      effectiveFrom,
      zeroCost: cost.ok && cost.zero === true,
      errors,
      productName: cell(row, 'productName').slice(0, 200) || null,
      skuSpec: cell(row, 'skuSpec').slice(0, 200) || null,
    });
  }
  return { ok: true, rows: out };
}
