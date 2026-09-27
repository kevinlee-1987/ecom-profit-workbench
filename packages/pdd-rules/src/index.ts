/**
 * 拼多多共享规则包（002 contracts/pdd-rules.md）：插件和服务端对报表格式和个人信息定义的唯一来源。
 * 纯 TypeScript，不依赖任何运行时库，可以同时在 Node 和浏览器 Worker 中运行。
 */
export { normalizeHeader } from './normalize.js';
export { mergePii, PII, scanPii, type PiiResult, type PiiRules } from './pii.js';
export { extractProvince, PROVINCE_NAMES, UNKNOWN_PROVINCE } from './province.js';

/** 规则变化时必须升级，并同时发布插件新版本和服务端 */
export const RULES_VERSION = '2026-09.0';

export type ReportKey =
  | 'ORDER'
  | 'BILL_FUND_DETAIL'
  | 'BILL_RECONCILIATION'
  | 'PROMO_FULL_SITE'
  | 'PROMO_SEARCH'
  | 'PROMO_SCENE'
  | 'PRODUCT';

export interface ColumnSet {
  required: Record<string, string[]>;
  optional: Record<string, string[]>;
  idFields: string[];
}

const empty = (): ColumnSet => ({ required: {}, optional: {}, idFields: [] });

/**
 * 各类报表的列名：标准字段 → 可接受的列名（与 003 的 ReportSpec 共用）。
 * 【M0 确认】全部留空：列名必须从 M0 卖家的真实报表中确认后填写（宪章 2.0.0 原则 VI），不能凭猜测。
 */
export const COLUMNS: Record<ReportKey, ColumnSet> = {
  ORDER: empty(),
  BILL_FUND_DETAIL: empty(),
  BILL_RECONCILIATION: empty(),
  PROMO_FULL_SITE: empty(),
  PROMO_SEARCH: empty(),
  PROMO_SCENE: empty(),
  PRODUCT: empty(),
};

/**
 * 每类报表中要在插件本地去掉的列，以及用来提取省份的地址列。
 * 【M0 确认】留空，原因同上；插件（002）在 M0 之后实现。
 */
export const STRIP: Record<string, { dropHeaders: string[]; addressHeader?: string; provinceHeader: '省份' }> = {};
