import type { Dec } from '../../shared/decimal.js';
import { errorMessage, warningMessage } from './messages.js';
import { ALL_HISTORY_DATE, keyScopeId, type CostKeyScope, type DateRule, type ImportAction, type RowError, type RowWarning, type Sheet } from './types.js';

/** 解析后的一行（错误在解析阶段已经收集） */
export interface ParsedRow {
  sheet: Sheet;
  rowNumber: number;
  key: CostKeyScope | null;
  unitCost: Dec | null;
  /** 填写的生效日期；没填为 null */
  effectiveFrom: string | null;
  zeroCost: boolean;
  errors: RowError[];
  productName: string | null;
  skuSpec: string | null;
}

/** 同一键、同一范围下已有的记录 */
export interface ExistingRecord {
  id: string;
  version: number;
  unitCost: Dec;
  effectiveFrom: string;
}

export interface PreviewRow extends ParsedRow {
  action: ImportAction;
  dateRule: DateRule | null;
  /** 最终采用的生效日期 */
  resolvedFrom: string | null;
  targetRecordId: string | null;
  targetVersion: number | null;
  previousUnitCost: Dec | null;
  warnings: RowWarning[];
}

/**
 * 判定一行的动作（004 research R3，纯函数）：
 * - 有错误 → ERROR
 * - 填了日期：与已有记录同日期 → 成本相同 UNCHANGED，不同 CHANGED（修正那条记录）；否则 NEW（EXPLICIT）
 * - 没填日期：该键该范围下没有任何记录 → NEW，适用全部历史（1970-01-01）；
 *   已有记录 → 成本与当前生效成本相同为 UNCHANGED，否则按今天调价（今天已有记录时为 CHANGED）
 * 共用成本（storeId 为空）有变化时给出「将影响 N 个店铺」警告。
 */
export function decideRow(row: ParsedRow, existing: readonly ExistingRecord[], today: string, storeCount: number): PreviewRow {
  const base = { ...row, targetRecordId: null, targetVersion: null, previousUnitCost: null };
  const warnings: RowWarning[] = row.zeroCost ? [{ code: 'ZERO_COST', message: warningMessage('ZERO_COST') }] : [];
  if (row.errors.length > 0 || !row.key || !row.unitCost) {
    return { ...base, action: 'ERROR', dateRule: null, resolvedFrom: null, warnings };
  }
  const cost = row.unitCost;

  let dateRule: DateRule;
  let date: string;
  if (row.effectiveFrom) {
    dateRule = 'EXPLICIT';
    date = row.effectiveFrom;
  } else if (existing.length === 0) {
    dateRule = 'FIRST_ALL_HISTORY';
    date = ALL_HISTORY_DATE;
  } else {
    dateRule = 'REPRICE_TODAY';
    date = today;
    const current = existing.filter((e) => e.effectiveFrom <= today).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    if (current && current.unitCost.eq(cost)) {
      return { ...base, action: 'UNCHANGED', dateRule, resolvedFrom: current.effectiveFrom, warnings };
    }
  }

  const same = existing.find((e) => e.effectiveFrom === date);
  let result: PreviewRow;
  if (!same) {
    result = { ...base, action: 'NEW', dateRule, resolvedFrom: date, warnings };
  } else if (same.unitCost.eq(cost)) {
    result = { ...base, action: 'UNCHANGED', dateRule, resolvedFrom: date, warnings };
  } else {
    result = {
      ...base,
      action: 'CHANGED',
      dateRule,
      resolvedFrom: date,
      targetRecordId: same.id,
      targetVersion: same.version,
      previousUnitCost: same.unitCost,
      warnings,
    };
  }
  if (row.key.storeId === null && result.action !== 'UNCHANGED') {
    result.warnings = [...result.warnings, { code: 'AFFECTS_STORES', n: storeCount, message: warningMessage('AFFECTS_STORES', storeCount) }];
  }
  return result;
}

/** 文件中同键、同范围、同生效日期的行都记为 DUPLICATE_IN_FILE（让卖家自己决定保留哪一行） */
export function markDuplicates(rows: readonly PreviewRow[]): PreviewRow[] {
  const groups = new Map<string, PreviewRow[]>();
  for (const r of rows) {
    if (r.action === 'ERROR' || !r.key || !r.resolvedFrom) continue;
    const id = `${keyScopeId(r.key)}|${r.resolvedFrom}`;
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  const dup = new Set<PreviewRow>();
  for (const g of groups.values()) if (g.length > 1) g.forEach((r) => dup.add(r));
  return rows.map((r) =>
    dup.has(r)
      ? {
          ...r,
          action: 'ERROR' as const,
          targetRecordId: null,
          targetVersion: null,
          previousUnitCost: null,
          errors: [...r.errors, { field: '生效日期', code: 'DUPLICATE_IN_FILE' as const, message: errorMessage(r.rowNumber, '生效日期', 'DUPLICATE_IN_FILE') }],
        }
      : r,
  );
}

export interface ImportCounts {
  new: number;
  changed: number;
  unchanged: number;
  error: number;
  warning: number;
}

export function countActions(rows: readonly PreviewRow[]): ImportCounts {
  const c: ImportCounts = { new: 0, changed: 0, unchanged: 0, error: 0, warning: 0 };
  for (const r of rows) {
    if (r.action === 'NEW') c.new++;
    else if (r.action === 'CHANGED') c.changed++;
    else if (r.action === 'UNCHANGED') c.unchanged++;
    else c.error++;
    if (r.warnings.length > 0) c.warning++;
  }
  return c;
}
