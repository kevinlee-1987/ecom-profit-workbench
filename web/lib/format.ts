/**
 * 页面上的数字换算。金额和比率在前后端之间都用字符串传递，这里只做字符串层面的小数点移动，避免浮点误差。
 */

/** 百分比字符串 → 比率字符串，如 "80" → "0.80"、"33.3" → "0.333"；格式不对返回 null */
export function pctToRatio(pct: string): string | null {
  const s = pct.trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const digits = `${m[1]}${m[2] ?? ''}`.padStart(3 + (m[2]?.length ?? 0), '0');
  const point = digits.length - 2 - (m[2]?.length ?? 0);
  return `${digits.slice(0, point)}.${digits.slice(point)}`.replace(/^0+(?=\d)/, '');
}

/** 比率字符串 → 百分比字符串，如 "0.8000" → "80"、"0.3330" → "33.3" */
export function ratioToPct(ratio: string | null): string {
  if (ratio === null) return '';
  const m = /^(\d+)(?:\.(\d+))?$/.exec(ratio.trim());
  if (!m) return '';
  const frac = (m[2] ?? '').padEnd(2, '0');
  const int = `${m[1]}${frac.slice(0, 2)}`.replace(/^0+(?=\d)/, '');
  const rest = frac.slice(2).replace(/0+$/, '');
  return rest ? `${int}.${rest}` : int;
}
