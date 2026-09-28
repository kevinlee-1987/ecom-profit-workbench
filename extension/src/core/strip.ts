import { extractProvince, normalizeHeader, scanPii } from '@pdd-profit/pdd-rules';
import * as XLSX from 'xlsx';
import { decodeText, parseCsv, toCsv } from './csv';

/**
 * 本地脱敏（002 T011、research R5，宪章原则 I）：解析 → 去掉个人信息列 → 从地址列提取「省份」→ 自检 → 输出。
 * 自检和服务端调用同一个 scanPii（contracts/pdd-rules.md 约束 3）；命中，或者找不到预期的列，都抛 StripSelfCheckError，
 * 调用方不上传、暂停这一类并上报。原始字节只在内存中处理，不写入任何存储。
 */
export interface StripRule {
  /** 要整列去掉的列名（规范化后完全相同） */
  dropHeaders: readonly string[];
  /** 用来提取省份的地址列（本身也在 dropHeaders 中） */
  addressHeader?: string;
  provinceHeader: '省份';
  /** 用来定位表头行、并确认报表格式没变的列；全部找到才算表头 */
  expectHeaders: readonly string[];
  /** ID 类列（订单号、SKU ID 等）：内容检测时跳过，避免长数字被误判为手机号 */
  idHeaders: readonly string[];
}

export type StripFailure = 'RULES_MISSING' | 'UNREADABLE' | 'HEADER_NOT_FOUND' | 'ADDRESS_COLUMN_MISSING' | 'PII_REMAINS';

export class StripSelfCheckError extends Error {
  constructor(
    readonly reason: StripFailure,
    /** 只有列名，没有单元格内容 */
    readonly columns: readonly string[] = [],
  ) {
    super(`脱敏自检不通过：${reason}`);
    this.name = 'StripSelfCheckError';
  }
}

export interface StripResult {
  bytes: ArrayBuffer;
  format: 'csv' | 'xlsx';
  rowCount: number;
  droppedColumns: string[];
}

type Cell = string | number | boolean;
/** 表头最多出现在前 30 行（前面可能有说明行） */
const HEADER_SCAN_ROWS = 30;

function readRows(bytes: ArrayBuffer, format: 'csv' | 'xlsx'): Cell[][] {
  try {
    if (format === 'csv') return parseCsv(decodeText(bytes));
    const wb = XLSX.read(new Uint8Array(bytes), { type: 'array', dense: true, cellDates: false, cellHTML: false, cellFormula: false });
    const first = wb.SheetNames[0];
    const sheet = first ? wb.Sheets[first] : undefined;
    if (!sheet) throw new Error('没有工作表');
    return XLSX.utils.sheet_to_json<Cell[]>(sheet, { header: 1, raw: true, defval: '', blankrows: true });
  } catch {
    throw new StripSelfCheckError('UNREADABLE');
  }
}

const text = (c: Cell | undefined): string => (c === undefined ? '' : typeof c === 'string' ? c : String(c));

export function stripReport(bytes: ArrayBuffer, format: 'csv' | 'xlsx', rule: StripRule | undefined): StripResult {
  if (!rule || rule.expectHeaders.length === 0) throw new StripSelfCheckError('RULES_MISSING');
  const rows = readRows(bytes, format);

  const expect = rule.expectHeaders.map(normalizeHeader);
  const headerIdx = rows.slice(0, HEADER_SCAN_ROWS).findIndex((r) => {
    const names = new Set(r.map((c) => normalizeHeader(text(c))));
    return expect.every((h) => names.has(h));
  });
  if (headerIdx < 0) throw new StripSelfCheckError('HEADER_NOT_FOUND', rule.expectHeaders);

  const preamble = rows.slice(0, headerIdx);
  const header = (rows[headerIdx] ?? []).map((c) => normalizeHeader(text(c)));
  const body = rows.slice(headerIdx + 1).filter((r) => r.some((c) => text(c).trim() !== ''));

  const drop = new Set(rule.dropHeaders.map(normalizeHeader));
  const addrName = rule.addressHeader ? normalizeHeader(rule.addressHeader) : null;
  const addrIdx = addrName ? header.indexOf(addrName) : -1;
  if (addrName && addrIdx < 0) throw new StripSelfCheckError('ADDRESS_COLUMN_MISSING', [addrName]);

  // 输出的列：保持原顺序；地址列的位置换成「省份」
  const plan: Array<{ src: number } | { province: number }> = [];
  const droppedColumns: string[] = [];
  header.forEach((h, i) => {
    if (i === addrIdx) {
      plan.push({ province: i });
      droppedColumns.push(h);
    } else if (drop.has(h)) droppedColumns.push(h);
    else plan.push({ src: i });
  });
  const width = body.reduce((w, r) => Math.max(w, r.length), header.length);
  for (let i = header.length; i < width; i++) plan.push({ src: i });

  const outHeader: string[] = plan.map((p) => ('src' in p ? (header[p.src] ?? '') : rule.provinceHeader));
  const outBody: Cell[][] = body.map((r) => plan.map((p) => ('src' in p ? (r[p.src] ?? '') : extractProvince(text(r[p.province])))));

  // 自检：与服务端同一套规则，检查表头、说明行和全部内容
  const ids = new Set(rule.idHeaders.map(normalizeHeader));
  const idIdx = new Set(outHeader.map((h, i) => (ids.has(h) ? i : -1)).filter((i) => i >= 0));
  const hits = new Set<string>();
  const check = (h: readonly string[], rs: Iterable<readonly string[]>, idc: ReadonlySet<number>) => {
    const r = scanPii(h, rs, idc);
    if (r.hit) r.columns.forEach((c) => hits.add(c));
  };
  check(outHeader, outBody.map((r) => r.map(text)), idIdx);
  // 说明行：列名规则与服务端一致；另外检查内容（例如说明里写了手机号），比服务端更严
  for (const p of preamble) {
    check(p.map(text), [], new Set());
    check([], [p.map(text)], new Set());
  }
  if (hits.size > 0) throw new StripSelfCheckError('PII_REMAINS', [...hits].sort());

  const all: Cell[][] = [...preamble, outHeader, ...outBody];
  if (format === 'csv') return { bytes: toCsv(all.map((r) => r.map(text))), format, rowCount: outBody.length, droppedColumns };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(all), 'Sheet1');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer;
  return { bytes: out, format, rowCount: outBody.length, droppedColumns };
}
