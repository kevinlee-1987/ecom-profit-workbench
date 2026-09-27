import type { BREAKEVEN_FLAGS, FEE_KINDS, PLAN_VERDICTS, PROFIT_STATUSES, SOURCES } from '@pdd-profit/server/profit/core/types.js';
import type { REPORT_KINDS } from '@pdd-profit/server/dashboard/types.js';

/** 看板上的中文文案（006 T011，contracts/pages.md 第 5、7 节）；`satisfies` 保证枚举新增值时这里不会漏 */
export const VERDICT_LABEL = {
  PROFIT: '盈利',
  NEAR_BREAKEVEN: '接近保本',
  LOSS: '亏钱',
  NO_SPEND: '无花费',
  SPEND_NO_SALES: '有花费无成交（全亏）',
  UNKNOWN: '无法判断（成本缺失）',
} satisfies Record<(typeof PLAN_VERDICTS)[number], string>;

export const PRODUCT_FLAG_LABEL = {
  OK: '',
  LOSS_WITHOUT_PROMO: '不推广也亏损',
  INSUFFICIENT_DATA: '数据不足',
} satisfies Record<(typeof BREAKEVEN_FLAGS)[number], string>;

export const SOURCE_LABEL = {
  ORDER: '订单报表',
  COST_TABLE: '成本表',
  FEE_RULE: '费率规则',
  SELLER_CONFIG: '卖家费用设置',
  PROMO_REPORT: '推广报表',
  HISTORICAL_RATE: '历史退款率估算',
  BILL: '平台账单',
  REFUND: '退款冲回',
} satisfies Record<(typeof SOURCES)[number], string>;

export const FEE_KIND_LABEL = {
  INCOME: '成交收入',
  GOODS_COST: '商品成本',
  TECH_SERVICE: '技术服务费',
  COMMISSION: '佣金',
  SHIPPING_INSURANCE: '运费险',
  WAYBILL: '面单',
  PACKAGING: '包材赠品',
  PROMO: '推广费',
  REFUND_LOSS_EST: '预估退款损失',
  REFUND_REVERSAL: '退款冲回',
  OTHER: '其他',
} satisfies Record<(typeof FEE_KINDS)[number], string>;

export const PROFIT_STATUS_LABEL = {
  ESTIMATED: '预估',
  PENDING_SETTLEMENT: '待结算',
  ACTUAL: '已结算（实际）',
  REVERSED: '已冲回',
} satisfies Record<(typeof PROFIT_STATUSES)[number], string>;

export const REPORT_KIND_LABEL = {
  ORDER: '订单',
  BILL: '资金',
  PROMO: '推广',
  PRODUCT: '商品',
} satisfies Record<(typeof REPORT_KINDS)[number], string>;

/** 推广计划类型（003 的 subKind），未知类型原样显示 */
export const PLAN_TYPE_LABEL: Record<string, string> = { FULL_SITE: '全站推广', SEARCH: '搜索推广', SCENE: '场景推广' };

export const BASIS_LABEL = { ESTIMATED: '预估', ACTUAL: '实际' } as const;
export const DATE_BASIS_LABEL = { ORDER_DATE: '按下单日', SETTLEMENT_DATE: '按结算日' } as const;

export const label = <T extends Record<string, string>>(table: T, key: string): string => (key in table ? (table[key as keyof T] as string) : key);
