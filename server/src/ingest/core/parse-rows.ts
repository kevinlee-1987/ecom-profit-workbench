import type { ParsedRowError, ReportSpec } from './types.js';

const MAX_RAW = 200;

/**
 * 逐行校验并标准化（003 contracts/report-spec.md，不变量 5）：
 * 把每行按 columnMap 取成「标准字段 → 原始单元格」，交给 spec.rowSchema；
 * 不合法的行记为错误 {rowNumber, field, rawValue（截断到 200 字符）, reason}，不填任何默认值。
 * 整行为空的行跳过、不计数。
 * @param firstRowNumber 第一条数据行在文件中的行号（从 1 开始）
 */
export async function parseRows<Row>(
  rows: AsyncIterable<string[]> | Iterable<string[]>,
  columnMap: ReadonlyMap<string, number>,
  spec: Pick<ReportSpec<Row>, 'rowSchema'>,
  firstRowNumber: number,
): Promise<{ ok: Row[]; errors: ParsedRowError[]; total: number }> {
  const ok: Row[] = [];
  const errors: ParsedRowError[] = [];
  let total = 0;
  let rowNumber = firstRowNumber - 1;

  for await (const cells of rows) {
    rowNumber += 1;
    if (cells.every((c) => c.trim() === '')) continue;
    total += 1;
    const raw: Record<string, string> = {};
    for (const [field, idx] of columnMap) raw[field] = (cells[idx] ?? '').trim();

    const result = spec.rowSchema.safeParse(raw);
    if (result.success) {
      ok.push(result.data);
    } else {
      const issue = result.error.issues[0];
      const field = issue?.path.map(String).join('.') || '(row)';
      errors.push({
        rowNumber,
        field,
        rawValue: (raw[field] ?? '').slice(0, MAX_RAW),
        reason: issue?.message ?? '不合法',
      });
    }
  }
  return { ok, errors, total };
}
