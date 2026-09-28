import type { RunSnapshot } from '../profit/services/profit-query.service.js';
import type { Role } from '../shared/permissions.js';

/**
 * 006 看板的类型（data-model C1–C8）。金额和比率一律是 Decimal 字符串（完整精度），只在页面用 fmtMoney / fmtRoi / fmtPct 格式化；
 * 任何视图模型里都不出现 JS number 表示的金额。
 */
export type DecimalString = string;

export type { RunSnapshot };

export const DATE_PRESETS = ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth', 'custom'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];
export const GRANULARITIES = ['day', 'week', 'month'] as const;
export type Granularity = (typeof GRANULARITIES)[number];
export const DATE_BASES = ['ORDER_DATE', 'SETTLEMENT_DATE'] as const;
export type DateBasis = (typeof DATE_BASES)[number];
export const WINDOWS = [1, 7, 14, 30] as const;
export type WindowDays = (typeof WINDOWS)[number];

export type DashboardView = 'breakeven' | 'overview' | 'products' | 'stores' | 'funnel' | 'alerts' | 'detail';

/** C1：鉴权后的看板范围 */
export interface DashboardScope {
  tenantId: string;
  userId: string;
  role: Role;
  /** 本租户全部 ACTIVE 店铺（选择器用） */
  stores: Array<{ id: string; name: string; platform: string; shopType: string | null; syncEnabled: boolean; boundAt: Date }>;
  /** 本次请求选中的店铺 */
  storeIds: string[];
  visibleFrom: string | null;
  visibleDays: number | null;
  canWrite: { cost: boolean; sellerFee: boolean; plan: boolean };
}

/** C2：从 URL 解析出的筛选条件 */
export interface DashboardFilter {
  stores: 'all' | string[];
  /** 009：平台筛选（ALL 或平台注册表中的平台），与 stores 取交集 */
  platform: string;
  preset: DatePreset;
  from: string;
  to: string;
  granularity: Granularity;
  basis: DateBasis;
  window: WindowDays;
  sort: string;
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
  q: string | null;
}

/** 浏览器 Cookie 中保存的上次选择（research R8） */
export interface DashboardPrefs {
  stores?: 'all' | string[];
  platform?: string;
  preset?: DatePreset;
  granularity?: Granularity;
  basis?: DateBasis;
  window?: WindowDays;
}

export const REPORT_KINDS = ['ORDER', 'BILL', 'PROMO', 'PRODUCT'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** C3：数据可信度提示 */
export interface AlertSet {
  dataUpdatedAt: string | null;
  stores: Array<{
    storeId: string;
    storeName: string;
    syncStale: Array<{ kind: ReportKind; lastSuccessAt: string | null; lastFailure: unknown }>;
    syncPaused: boolean;
    firstSyncPending: boolean;
    sellerFeeMissing: boolean;
    rebuilding: boolean;
  }>;
  costCoverage: { ratio: DecimalString | null; belowThreshold: boolean; missingProducts: MissingProduct[] };
  canWrite: DashboardScope['canWrite'];
}

export interface MissingProduct {
  storeId: string;
  productId: string;
  productName: string | null;
  skuId: string;
  merchantCode: string | null;
  orderCount: number;
  income: DecimalString;
}
