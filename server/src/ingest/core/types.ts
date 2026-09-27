import type { ZodType } from 'zod';

/**
 * 报表规格与解析引擎的类型（003 contracts/report-spec.md）。
 * 引擎与平台无关，平台差异全部由 ReportSpec 声明（宪章原则 V）。
 */
export type ReportKind = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';

export interface ColumnDef {
  /** 标准字段名，如 orderNo、sellerIncome */
  field: string;
  /** 可接受的列名（去掉首尾空格、统一全角括号后再比较） */
  aliases: string[];
  /** ID 类列：跳过手机号内容检测（research R5） */
  isId?: boolean;
}

export interface ReportSpec<Row> {
  platform: string;
  kind: ReportKind;
  subKind?: string;
  /** 规则变化时必须升级 */
  ruleVersion: string;
  requiredColumns: ColumnDef[];
  optionalColumns: ColumnDef[];
  /** 报表中的店铺标识列（FR-005） */
  storeIdColumn?: string;
  /** 从表头前的说明行中提取导出时间 */
  exportedAt?: (preamble: string[][]) => Date | null;
  /** 原始单元格（按标准字段名）→ 标准化行；金额用 parseMoney 解析 */
  rowSchema: ZodType<Row, Record<string, string>>;
  /** YYYY-MM-DD，按 Asia/Shanghai */
  bizDateOf: (row: Row) => string;
}

export interface PiiRules {
  bannedHeaders: string[];
  contentPatterns: { name: string; regex: RegExp }[];
}

export interface ParsedRowError {
  /** 文件中的行号（从 1 开始，含说明行和表头） */
  rowNumber: number;
  field: string;
  /** 截断到 200 字符 */
  rawValue: string;
  reason: string;
}

export type HeaderResult =
  | { found: true; headerIndex: number; header: string[]; columnMap: Map<string, number>; missing: string[]; unknown: string[] }
  | { found: false };

export class UnreadableFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableFileError';
  }
}
