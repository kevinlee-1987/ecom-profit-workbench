import { parseMoney } from '../../ingest/core/money.js';
import type { Dec } from '../../shared/decimal.js';
import type { CostErrorCode } from './types.js';

/** 单元格解析结果：成功带值和可选警告，失败带错误码 */
export type CellResult<T> = { ok: true; value: T; zero?: boolean } | { ok: false; code: CostErrorCode };

/**
 * 单件成本（research R11）：复用 003 的 parseMoney（千分位、全角、「元」），另外去掉「/件」「每件」。
 * < 0 为 COST_NEGATIVE；无法解析为 COST_INVALID；= 0 时 zero = true（ZERO_COST 警告）。
 */
export function parseUnitCost(raw: string): CellResult<Dec> {
  const s = raw.replace(/[／/]\s*件|每件/g, '').trim();
  let d: Dec;
  try {
    d = parseMoney(s);
  } catch {
    return { ok: false, code: 'COST_INVALID' };
  }
  if (d.isNegative() && !d.isZero()) return { ok: false, code: 'COST_NEGATIVE' };
  if (d.decimalPlaces() > 4) return { ok: false, code: 'COST_INVALID' };
  return d.isZero() ? { ok: true, value: d.abs(), zero: true } : { ok: true, value: d };
}

const pad = (n: number) => String(n).padStart(2, '0');

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * 生效日期：接受 `YYYY-MM-DD`、`YYYY/M/D`、Excel 日期序列号，以及读取器把 Excel 日期单元格转成的 `YYYY-MM-DD 00:00:00`；
 * 其他格式为 DATE_INVALID。返回 `YYYY-MM-DD`。
 */
export function parseEffectiveDate(raw: string): CellResult<string> {
  const s = raw.trim();
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?: 00:00:00)?$/.exec(s);
  if (ymd) {
    const v = validYmd(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    return v ? { ok: true, value: v } : { ok: false, code: 'DATE_INVALID' };
  }
  if (/^\d{5}$/.test(s)) {
    // Excel 序列号：1899-12-30 为第 0 天（含 1900 年闰年 bug 的修正）
    const dt = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86_400_000);
    const v = validYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    return v ? { ok: true, value: v } : { ok: false, code: 'DATE_INVALID' };
  }
  return { ok: false, code: 'DATE_INVALID' };
}
