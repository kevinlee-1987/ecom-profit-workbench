/**
 * 按错误行比例判定批次结果（003 data-model §3，不变量 3）：
 * 错误率 > 1% → FORMAT_MISMATCH；0 < 错误率 ≤ 1% → PARTIAL；没有错误（含空报表）→ SUCCEEDED。
 * 用整数比较，避免浮点误差。
 */
export function decide(total: number, errorCount: number): 'SUCCEEDED' | 'PARTIAL' | 'FORMAT_MISMATCH' {
  if (errorCount <= 0 || total <= 0) return 'SUCCEEDED';
  if (errorCount * 100 > total) return 'FORMAT_MISMATCH';
  return 'PARTIAL';
}
