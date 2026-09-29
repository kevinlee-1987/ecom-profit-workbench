import type { ColumnSet, PlatformRules } from './types.js';

/** 拼多多的报表 */
export type PddReportKey = 'ORDER' | 'BILL_FUND_DETAIL' | 'BILL_RECONCILIATION' | 'PROMO_FULL_SITE' | 'PROMO_SEARCH' | 'PROMO_SCENE' | 'PRODUCT';

const empty = (): ColumnSet => ({ required: {}, optional: {}, idFields: [] });

/**
 * 拼多多的规则。
 * 【M0 确认】COLUMNS、STRIP 全部留空：列名必须从 M0 卖家的真实报表中确认后填写（宪章原则 VI），不能凭猜测。
 */
export const PDD_RULES: PlatformRules = {
  RULES_VERSION: '2026-09.1', // 2026-09.1：打码姓名规则只认常见姓氏（009 代码审查）
  COLUMNS: {
    ORDER: empty(),
    BILL_FUND_DETAIL: empty(),
    BILL_RECONCILIATION: empty(),
    PROMO_FULL_SITE: empty(),
    PROMO_SEARCH: empty(),
    PROMO_SCENE: empty(),
    PRODUCT: empty(),
  } satisfies Record<PddReportKey, ColumnSet>,
  STRIP: {},
};
