import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import ExcelJS from 'exceljs';
import { detectCsvEncoding, detectFormat, listSheets, readFirstRows, readRows, readRowsAfter, readXlsxSheet } from '../../../src/ingest/core/readers.js';
import { UnreadableFileError } from '../../../src/ingest/core/types.js';

const f = (name: string) => join(import.meta.dirname, '../../fixtures/ingest', name);
const all = async (it: AsyncIterable<string[]>) => {
  const out: string[][] = [];
  for await (const r of it) out.push(r);
  return out;
};

describe('readers（research R3）', () => {
  it('带 BOM 的 UTF-8 CSV：去掉 BOM，引号内的千分位逗号不拆列', async () => {
    expect(await detectCsvEncoding(f('utf8-bom.csv'))).toBe('utf8');
    const rows = await all(readRows(f('utf8-bom.csv')));
    expect(rows[0]?.[0]).toBe('订单编号');
    expect(rows[1]).toEqual(['A1', 'P1', '1,234.50', '2', '2026-09-19 10:00:00', '中文备注']);
    expect(rows).toHaveLength(3);
  });

  it('GBK 编码的 CSV 自动识别并正确解码', async () => {
    expect(await detectCsvEncoding(f('gbk.csv'))).toBe('gb18030');
    const rows = await all(readRows(f('gbk.csv')));
    expect(rows[0]?.[2]).toBe('金额(元)');
    expect(rows[1]?.[5]).toBe('中文备注');
  });

  it('带说明行的 CSV：保留说明行和空行，由表头定位处理', async () => {
    const first = await readFirstRows(f('preamble.csv'), 20);
    expect(first[0]?.[0]).toBe('导出时间：2026-09-20 08:00:00');
    expect(first[3]?.[0]).toBe('订单编号');
    const after = await all(readRowsAfter(f('preamble.csv'), 4));
    expect(after.map((r) => r[0])).toEqual(['A1', 'A2']);
  });

  it('XLSX：只读第一个工作表；数字、富文本转为文本；空行补齐以保持行号', async () => {
    expect(await detectFormat(f('sample.xlsx'))).toBe('xlsx');
    const rows = await all(readRows(f('sample.xlsx')));
    expect(rows[1]?.[0]).toBe('订单编号');
    expect(rows[2]).toEqual(['A1', 'P1', '1234.5', '2', '2026-09-19 10:00:00', '富文本备注']);
    expect(rows[3]).toEqual([]);
    expect(rows[4]?.[0]).toBe('A2');
    expect(rows.some((r) => r[0] === '不应读取')).toBe(false);
  });

  it('损坏的 XLSX 抛 UnreadableFileError', async () => {
    await expect(all(readRows(f('corrupt.xlsx')))).rejects.toBeInstanceOf(UnreadableFileError);
  });

  it('不存在的文件抛 UnreadableFileError', async () => {
    await expect(all(readRows(f('no-such-file.csv')))).rejects.toBeInstanceOf(UnreadableFileError);
  });

  it('多工作表（004 T013）：列出工作表名，按名称读取；日期单元格、公式结果转为文本；不存在的工作表返回 null', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('填写说明').addRow(['说明']);
    const ws = wb.addWorksheet('按 SKU');
    ws.addRow(['SKU ID', '单件成本', '生效日期']);
    ws.addRow(['K1', 12.5, new Date(Date.UTC(2026, 8, 1))]);
    ws.addRow([]);
    ws.addRow(['K2', { formula: 'B2*2', result: 25 }, '']);
    const path = join(await mkdtemp(join(tmpdir(), 'sheets-')), 'multi.xlsx');
    await wb.xlsx.writeFile(path);

    expect(await listSheets(path)).toEqual(['填写说明', '按 SKU']);
    expect(await readXlsxSheet(path, '按 SKU')).toEqual([
      ['SKU ID', '单件成本', '生效日期'],
      ['K1', '12.5', '2026-09-01 00:00:00'],
      [],
      ['K2', '25', ''],
    ]);
    expect(await readXlsxSheet(path, '按商品')).toBeNull();
  });
});
