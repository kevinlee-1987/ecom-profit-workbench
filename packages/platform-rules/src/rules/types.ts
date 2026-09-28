export interface ColumnSet {
  required: Record<string, string[]>;
  optional: Record<string, string[]>;
  idFields: string[];
}

/** 一类报表中要在插件本地去掉的列，以及用来提取省份的地址列 */
export interface StripSpec {
  dropHeaders: string[];
  addressHeader?: string;
  provinceHeader: '省份';
}

/** 一个平台的报表规则 */
export interface PlatformRules {
  /** 这个平台的规则变化时必须升级，并同时发布插件新版本和服务端；其他平台的版本不变 */
  RULES_VERSION: string;
  /** 各类报表的列名：标准字段 → 可接受的列名（与 003 的 ReportSpec 共用）。键由各平台自己定义 */
  COLUMNS: Record<string, ColumnSet>;
  STRIP: Record<string, StripSpec>;
  /** 按店铺类型覆盖（只有平台下不同店铺类型的报表格式不同时才用） */
  byShopType?: Record<string, Partial<Pick<PlatformRules, 'COLUMNS' | 'STRIP'>>>;
}
