import { D, fmtPct } from '@pdd-profit/server/shared/decimal.js';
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

export const DATE_BASIS_LABEL = { ORDER_DATE: '按下单日', SETTLEMENT_DATE: '按结算日' } as const;

/** 利润状态变化的原因（order-profit.repo / profit jobs 的 reason） */
export const EVENT_REASON_LABEL: Record<string, string> = {
  created: '首次计算',
  initial: '首次计算',
  recalc: '订单数据更新后重算',
  cost: '成本变更后重算',
  config: '费用设置变更后重算',
  promo: '推广数据更新后重算',
  refund: '发生退款',
  reconcile: '账单对账',
  rebuild: '全量重算',
};

/** 费用项参数（profit/core 各 component 的 params）：键 → 中文名，按阅读顺序排列（数据库 jsonb 不保留键的顺序）；feeRuleId 等内部标识不显示 */
const PARAM_LABEL: Record<string, string> = {
  sellerIncome: '卖家实收',
  keyType: '成本匹配方式',
  unitCost: '单件成本',
  qty: '件数',
  origin: '规则来源',
  method: '计算方式',
  value: '费率 / 金额',
  calibrated: '口径',
  configured: '已设置',
  waybillPerOrder: '每单面单费',
  packagingPerUnit: '每件包材',
  refundRate: '历史退款率',
  sampleSize: '样本订单数',
  base: '计算基数',
  promoShare: '分摊的推广费',
  sellerSideReversed: '卖家侧冲回',
};
const HIDDEN_PARAMS = new Set(['feeRuleId']);
const PARAM_VALUE: Record<string, Record<string, string>> = {
  keyType: { MERCHANT_CODE: '按商家编码', SKU_ID: '按 SKU', PRODUCT_ID: '按商品（兜底）' },
  method: { RATE_OF_INCOME: '按成交额比例', FIXED_PER_ORDER: '每单固定', FIXED_PER_UNIT: '每件固定' },
  calibrated: { true: '已按账单校准', false: '默认值，待校准' },
  configured: { true: '是', false: '否（按 0 计算）' },
};

const ORDER = Object.keys(PARAM_LABEL);
const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);

/** 费用项参数 → 「中文名：值」列表 */
export function paramEntries(params: unknown): Array<[string, string]> {
  if (!params || typeof params !== 'object') return [];
  const obj = params as Record<string, unknown>;
  // 比例类参数显示为百分比：历史退款率，以及按成交额比例计算的费率
  const isRate = (k: string) => k === 'refundRate' || (k === 'value' && obj['method'] === 'RATE_OF_INCOME');
  return Object.entries(obj)
    .filter(([k, v]) => !HIDDEN_PARAMS.has(k) && v !== null && v !== undefined && v !== '')
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([k, v]) => {
      const raw = typeof v === 'object' ? JSON.stringify(v) : String(v);
      const shown = isRate(k) && /^-?\d+(\.\d+)?$/.test(raw) ? fmtPct(D(raw)) : (PARAM_VALUE[k]?.[raw] ?? raw);
      return [k === 'value' && isRate(k) ? '费率' : (PARAM_LABEL[k] ?? k), shown];
    });
}

export const label = <T extends Record<string, string>>(table: T, key: string): string => (key in table ? (table[key as keyof T] as string) : key);
