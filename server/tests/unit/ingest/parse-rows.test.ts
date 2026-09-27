import { describe, expect, it } from 'vitest';
import { detectHeader } from '../../../src/ingest/core/header.js';
import { parseRows } from '../../../src/ingest/core/parse-rows.js';
import { TEST_SPEC } from '../../fixtures/ingest/test-spec.js';

const HEADER = ['订单编号', '商品编号', '金额(元)', '数量', '下单时间', '备注'];
const found = detectHeader([HEADER], TEST_SPEC);
if (!found.found) throw new Error('应当找到表头');
const columnMap = found.columnMap;

const rows: string[][] = [
  ['A1', 'P1', '1,234.50元', '2', '2026-09-19 10:00:00', ''],
  ['A2', 'P1', '(12.30)', '1', '2026-09-19 11:00:00', '加急'],
  ['A3', 'P2', 'abc', '1', '2026-09-19 12:00:00', ''],
  ['', 'P2', '10', '1', '2026-09-19 12:00:00', ''],
  ['A5', 'P2', '10', '0', '2026-09-19 12:00:00', ''],
  ['', '', '', '', '', ''],
  ['A6', 'P3', '5', '1', '2026/09/19', ''],
];

describe('parseRows（不变量 5）', () => {
  it('合法行标准化；不合法的行进入 errors，不填默认值；整行为空的行不计数', async () => {
    const r = await parseRows(rows, columnMap, TEST_SPEC, 2);
    expect(r.total).toBe(6);
    expect(r.ok.map((x) => [x.orderNo, x.amount, x.quantity, x.remark])).toEqual([
      ['A1', '1234.5000', 2, null],
      ['A2', '-12.3000', 1, '加急'],
    ]);
    expect(r.errors).toEqual([
      { rowNumber: 4, field: 'amount', rawValue: 'abc', reason: '金额无法解析' },
      { rowNumber: 5, field: 'orderNo', rawValue: '', reason: '订单编号不能为空' },
      { rowNumber: 6, field: 'quantity', rawValue: '0', reason: '数量必须 ≥ 1' },
      { rowNumber: 8, field: 'orderedAt', rawValue: '2026/09/19', reason: '下单时间格式不对' },
    ]);
  });

  it('同一份输入解析两次，输出完全相同', async () => {
    const a = await parseRows(rows, columnMap, TEST_SPEC, 2);
    const b = await parseRows(rows, columnMap, TEST_SPEC, 2);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('rawValue 截断到 200 字符', async () => {
    const long = 'x'.repeat(500);
    const r = await parseRows([['A1', 'P1', long, '1', '2026-09-19 10:00:00', '']], columnMap, TEST_SPEC, 2);
    expect(r.errors[0]?.rawValue).toHaveLength(200);
  });

  it('支持异步行流', async () => {
    async function* gen(): AsyncGenerator<string[]> {
      yield ['A1', 'P1', '1', '1', '2026-09-19 10:00:00', ''];
      yield ['A2', 'P1', '2', '1', '2026-09-19 10:00:00', ''];
    }
    const r = await parseRows(gen(), columnMap, TEST_SPEC, 2);
    expect(r.ok).toHaveLength(2);
  });
});
