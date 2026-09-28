import { scanPii } from '@pdd-profit/platform-rules';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { MOCK_STRIP_RULE } from '../../src/adapters/mock';
import { decodeText, parseCsv, toCsv } from '../../src/core/csv';
import { stripReport, StripSelfCheckError, type StripRule } from '../../src/core/strip';

/** 合成的订单报表：说明行 + 表头 + 含个人信息的数据行（虚构列名，见 adapters/mock） */
const HEADER = ['单号', '商品编号', '商品名称', '收货人', '手机号', '收货地址', '金额', '备注'];
const row = (i: number) => [`2609${String(i).padStart(14, '0')}`, '13800138000123', `商品,"${i}"`, '张三', '13912345678', '浙江省杭州市西湖区文三路 1 号', '19.90', ''];
const csvOf = (rows: string[][]) => toCsv(rows);
const bodyOf = (bytes: ArrayBuffer) => parseCsv(decodeText(bytes));

/** 002 T011：本地脱敏与自检 */
describe('stripReport', () => {
  it('去掉个人信息列、地址列的位置换成「省份」；说明行和其余列原样保留；输出带 BOM 的 UTF-8', () => {
    const src = csvOf([['导出时间：2026-09-28'], HEADER, row(1), row(2)]);
    const r = stripReport(src, 'csv', MOCK_STRIP_RULE);
    const out = bodyOf(r.bytes);
    expect(new Uint8Array(r.bytes).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect(out[0]).toEqual(['导出时间：2026-09-28']);
    expect(out[1]).toEqual(['单号', '商品编号', '商品名称', '省份', '金额', '备注']);
    expect(out[2]).toEqual(['260900000000000001', '13800138000123', '商品,"1"', '浙江省', '19.90', '']);
    expect(r).toMatchObject({ rowCount: 2, droppedColumns: ['收货人', '手机号', '收货地址'] });
    const text = new TextDecoder().decode(r.bytes);
    for (const s of ['张三', '13912345678', '文三路']) expect(text).not.toContain(s);
    // 约束 1：脱敏后再跑一次共享规则，不命中
    expect(scanPii(out[1] ?? [], out.slice(2), new Set([0, 1]))).toEqual({ hit: false });
  });

  it('GBK 编码的 CSV 能读出来', () => {
    const gbk = new Uint8Array([0xb5, 0xa5, 0xba, 0xc5, 0x2c, 0xbd, 0xf0, 0xb6, 0xee, 0x0d, 0x0a, 0x31, 0x2c, 0x32]); // 「单号,金额\r\n1,2」
    expect(decodeText(gbk.buffer)).toBe('单号,金额\r\n1,2');
  });

  it('XLSX：只读第一个工作表，输出单工作表 XLSX，数字仍是数字', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['报表说明'], HEADER, ['A1', 'G1', '商品', '李四', '13700000000', '北京市朝阳区建国路 88 号', 12.5, '']]), '订单');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['收货人'], ['王五']]), '其他');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const r = stripReport(bytes, 'xlsx', MOCK_STRIP_RULE);
    const back = XLSX.read(new Uint8Array(r.bytes), { type: 'array' });
    expect(back.SheetNames).toHaveLength(1);
    const sheet = back.Sheets[back.SheetNames[0] ?? ''];
    // 读回时 SheetJS 会按工作表宽度补空单元格，比较前去掉行尾的空单元格
    const trim = (r: unknown[]) => r.slice(0, r.findLastIndex((c) => c !== '') + 1);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet ?? {}, { header: 1, raw: true, defval: '' }).map(trim);
    expect(rows).toEqual([['报表说明'], ['单号', '商品编号', '商品名称', '省份', '金额', '备注'], ['A1', 'G1', '商品', '北京市', 12.5]]);
  });

  it('自检：漏掉一列个人信息时拦下（只报列名，不带内容）', () => {
    const leaky: StripRule = { ...MOCK_STRIP_RULE, dropHeaders: ['收货人', '收货地址'] };
    const src = csvOf([HEADER, row(1)]);
    try {
      stripReport(src, 'csv', leaky);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StripSelfCheckError);
      expect(e).toMatchObject({ reason: 'PII_REMAINS', columns: ['手机号'] });
      expect(JSON.stringify(e)).not.toContain('13912345678');
    }
  });

  it('自检：普通列里出现手机号、说明行里出现手机号，都拦下；ID 列的长数字不误判', () => {
    const r1 = [...row(1)];
    r1[7] = '请联系 13912345678';
    expect(() => stripReport(csvOf([HEADER, r1]), 'csv', MOCK_STRIP_RULE)).toThrow(StripSelfCheckError);
    expect(() => stripReport(csvOf([['联系人电话 13600000000'], HEADER, row(1)]), 'csv', MOCK_STRIP_RULE)).toThrow(StripSelfCheckError);
    const id = [...row(1)];
    id[0] = '13912345678';
    expect(stripReport(csvOf([HEADER, id]), 'csv', MOCK_STRIP_RULE).rowCount).toBe(1);
  });

  it('格式变化：找不到预期的列、找不到地址列、规则未配置、文件读不出来', () => {
    const noAmount = HEADER.map((h) => (h === '金额' ? '实付' : h));
    expect(() => stripReport(csvOf([noAmount, row(1)]), 'csv', MOCK_STRIP_RULE)).toThrow(expect.objectContaining({ reason: 'HEADER_NOT_FOUND' }));
    const noAddr = HEADER.filter((h) => h !== '收货地址');
    expect(() => stripReport(csvOf([noAddr, row(1).slice(0, 7)]), 'csv', MOCK_STRIP_RULE)).toThrow(expect.objectContaining({ reason: 'ADDRESS_COLUMN_MISSING' }));
    expect(() => stripReport(csvOf([HEADER]), 'csv', undefined)).toThrow(expect.objectContaining({ reason: 'RULES_MISSING' }));
    // 损坏的文件：SheetJS 有时按文本读出来，结果是找不到表头；两种都会暂停这一类
    const bad = (() => {
      try {
        stripReport(new Uint8Array([1, 2, 3]).buffer, 'xlsx', MOCK_STRIP_RULE);
      } catch (e) {
        return e;
      }
    })();
    expect(bad).toBeInstanceOf(StripSelfCheckError);
    expect(['UNREADABLE', 'HEADER_NOT_FOUND']).toContain((bad as StripSelfCheckError).reason);
  });

  it('10 万行在 30 秒内完成（plan Performance Goals）', () => {
    const rows = [HEADER, ...Array.from({ length: 100_000 }, (_, i) => row(i))];
    const t = performance.now();
    const r = stripReport(csvOf(rows), 'csv', MOCK_STRIP_RULE);
    const ms = performance.now() - t;
    expect(r.rowCount).toBe(100_000);
    expect(ms).toBeLessThan(30_000);
  }, 60_000);
});
