import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { parse } from 'csv-parse';
import ExcelJS from 'exceljs';
import iconv from 'iconv-lite';
import { UnreadableFileError } from './types.js';

/**
 * 统一的行读取器（003 research R3）：CSV 按 BOM 和内容探测编码（UTF-8 / GBK），XLSX 流式读取第一个工作表。
 * 输出 AsyncIterable<string[]>，不整份读入内存；读不了时抛 UnreadableFileError。
 * 每次调用都从头读一遍文件：表头定位、个人信息检查、解析各读一次。
 */
export type FileFormat = 'csv' | 'xlsx';

const SAMPLE_BYTES = 64 * 1024;

async function readHead(path: string, n: number): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function detectFormat(path: string): Promise<FileFormat> {
  const head = await readHead(path, 4);
  // XLSX 是 zip 包，以 PK\x03\x04 开头
  return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04 ? 'xlsx' : 'csv';
}

/** 探测 CSV 编码：有 UTF-8 BOM 或能按 UTF-8 严格解码时为 UTF-8，否则按 GB18030（兼容 GBK）处理 */
export async function detectCsvEncoding(path: string): Promise<'utf8' | 'gb18030'> {
  const sample = await readHead(path, SAMPLE_BYTES);
  if (sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) return 'utf8';
  // 样本末尾可能截断在多字节字符中间，去掉最后 3 个字节再判断
  const probe = sample.length === SAMPLE_BYTES ? sample.subarray(0, sample.length - 3) : sample;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(probe);
    return 'utf8';
  } catch {
    return 'gb18030';
  }
}

export async function* readRows(path: string): AsyncGenerator<string[]> {
  let format: FileFormat;
  try {
    format = await detectFormat(path);
  } catch (e) {
    throw new UnreadableFileError(`文件无法打开：${(e as Error).message}`);
  }
  if (format === 'xlsx') yield* readXlsx(path);
  else yield* readCsv(path);
}

async function* readCsv(path: string): AsyncGenerator<string[]> {
  const encoding = await detectCsvEncoding(path);
  const source = createReadStream(path);
  const decoded = encoding === 'utf8' ? source : source.pipe(iconv.decodeStream('gb18030'));
  const parser = decoded.pipe(
    parse({ bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: false }),
  );
  try {
    for await (const record of parser) {
      yield (record as unknown[]).map((c) => String(c ?? ''));
    }
  } catch (e) {
    throw new UnreadableFileError(`CSV 无法解析：${(e as Error).message}`);
  } finally {
    source.destroy();
  }
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().replace('T', ' ').slice(0, 19);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o['richText'])) return (o['richText'] as Array<{ text?: string }>).map((t) => t.text ?? '').join('');
    if ('result' in o) return cellText(o['result']);
    if ('text' in o) return cellText(o['text']);
    return '';
  }
  return String(v);
}

/**
 * 流式读取失败时允许改用整份读入的最大文件大小【M0 确认】。
 * exceljs 的流式读取在 workbook.xml 位于 zip 包末尾时会出错（它自己生成的文件就是这种顺序）；
 * 这种情况下对不超过这个大小的文件整份读入重试，更大的文件判为无法读取，提示改用 CSV 导出。
 */
export const XLSX_FALLBACK_MAX_BYTES = 20 * 1024 * 1024;

function rowCells(values: unknown): string[] {
  const list = Array.isArray(values) ? (values as unknown[]).slice(1) : [];
  return Array.from({ length: list.length }, (_, i) => cellText(list[i]));
}

async function* readXlsx(path: string): AsyncGenerator<string[]> {
  try {
    yield* readXlsxStream(path);
    return;
  } catch (e) {
    const streamingBug = e instanceof TypeError && /reading 'sheets'/.test(e.message);
    if (!streamingBug) throw new UnreadableFileError(`XLSX 无法解析：${(e as Error).message}`);
  }
  const { size } = await stat(path);
  if (size > XLSX_FALLBACK_MAX_BYTES) {
    throw new UnreadableFileError('XLSX 文件结构不支持流式读取且文件过大，请改用 CSV 导出');
  }
  yield* readXlsxWhole(path);
}

async function* readXlsxStream(path: string): AsyncGenerator<string[]> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(path, {
    worksheets: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
  });
  for await (const worksheet of reader) {
    let expected = 1;
    for await (const row of worksheet) {
      // 流式读取会跳过空行，补上空行以保持行号与文件一致
      for (; expected < row.number; expected++) yield [];
      yield rowCells(row.values);
      expected = row.number + 1;
    }
    return; // 只读第一个工作表
  }
}

async function* readXlsxWhole(path: string): AsyncGenerator<string[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.readFile(path);
  } catch (e) {
    throw new UnreadableFileError(`XLSX 无法解析：${(e as Error).message}`);
  }
  const ws = wb.worksheets[0];
  if (!ws) return;
  for (let n = 1; n <= ws.rowCount; n++) yield rowCells(ws.getRow(n).values);
}

/**
 * 多工作表读取（004 T013，成本模板用）：整份读入后按工作表名取行。成本模板 ≤ 10 MB，整份读入没有问题。
 * 公式单元格取计算结果，合并单元格取左上角的值（exceljs 对合并区域的其他单元格返回主单元格的值）。
 */
async function loadWorkbook(path: string): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.readFile(path);
  } catch (e) {
    throw new UnreadableFileError(`XLSX 无法解析：${(e as Error).message}`);
  }
  return wb;
}

export async function listSheets(path: string): Promise<string[]> {
  return (await loadWorkbook(path)).worksheets.map((w) => w.name);
}

/** 读取指定工作表的全部行（行号与文件一致，空行为 []）；工作表不存在时返回 null */
export async function readXlsxSheet(path: string, sheetName: string): Promise<string[][] | null> {
  const ws = (await loadWorkbook(path)).getWorksheet(sheetName);
  if (!ws) return null;
  const rows: string[][] = [];
  for (let n = 1; n <= ws.rowCount; n++) rows.push(rowCells(ws.getRow(n).values));
  return rows;
}

/** 读取前 n 行（用于定位表头） */
export async function readFirstRows(path: string, n: number): Promise<string[][]> {
  const out: string[][] = [];
  for await (const row of readRows(path)) {
    out.push(row);
    if (out.length >= n) break;
  }
  return out;
}

/** 从第 skip 行之后开始读（跳过说明行和表头） */
export async function* readRowsAfter(path: string, skip: number): AsyncGenerator<string[]> {
  let i = 0;
  for await (const row of readRows(path)) {
    if (i++ < skip) continue;
    yield row;
  }
}
