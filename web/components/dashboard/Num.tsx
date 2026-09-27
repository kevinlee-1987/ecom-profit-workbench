import { D, fmtMoney, fmtPct, fmtRoi } from '@pdd-profit/server/shared/decimal.js';

/**
 * 看板上的数字（006 T021、research R12）：服务端给的是完整精度的 Decimal 字符串，只在这里取整显示。
 * 亏损同时用红色和文字标注（FR-006），不只靠颜色。
 */
type V = string | null | undefined;
const NA = <span className="text-gray-400">—</span>;
export const isNegative = (v: V) => v !== null && v !== undefined && D(v).isNegative() && !D(v).isZero();

export function Money({ v }: { v: V }) {
  return v === null || v === undefined ? NA : <span className="tabular-nums">{fmtMoney(D(v))}</span>;
}

export function SignedMoney({ v }: { v: V }) {
  if (v === null || v === undefined) return NA;
  return <span className={`tabular-nums ${isNegative(v) ? 'text-red-600' : ''}`}>{fmtMoney(D(v))}</span>;
}

export function Roi({ v }: { v: V }) {
  return v === null || v === undefined ? NA : <span className="tabular-nums">{fmtRoi(D(v))}</span>;
}

export function Pct({ v }: { v: V }) {
  return v === null || v === undefined ? NA : <span className={`tabular-nums ${isNegative(v) ? 'text-red-600' : ''}`}>{fmtPct(D(v))}</span>;
}

export function LossBadge({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return <span className="ml-1 rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">亏损</span>;
}
