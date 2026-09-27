import type { Dec } from '../../shared/decimal.js';

/** 费用类型（data-model D）。业务核心只认这些枚举，不认平台原始字段（宪章原则 V）。 */
export const FEE_KINDS = [
  'INCOME',
  'GOODS_COST',
  'TECH_SERVICE',
  'COMMISSION',
  'SHIPPING_INSURANCE',
  'WAYBILL',
  'PACKAGING',
  'PROMO',
  'REFUND_LOSS_EST',
  'REFUND_REVERSAL',
  'OTHER',
] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

/** 平台费用：预估时按费率规则估算，结算后取账单实扣 */
export const PLATFORM_FEE_KINDS = ['TECH_SERVICE', 'COMMISSION', 'SHIPPING_INSURANCE'] as const;
export type PlatformFeeKind = (typeof PLATFORM_FEE_KINDS)[number];

export const REFUND_TYPES = ['BEFORE_SHIP', 'REFUND_ONLY', 'RETURN_REFUND', 'PARTIAL'] as const;
export type RefundType = (typeof REFUND_TYPES)[number];

export const PROFIT_STATUSES = ['ESTIMATED', 'PENDING_SETTLEMENT', 'ACTUAL', 'REVERSED'] as const;
export type ProfitStatus = (typeof PROFIT_STATUSES)[number];

export const SOURCES = [
  'ORDER',
  'COST_TABLE',
  'FEE_RULE',
  'SELLER_CONFIG',
  'PROMO_REPORT',
  'HISTORICAL_RATE',
  'BILL',
  'REFUND',
] as const;
export type Source = (typeof SOURCES)[number];

export const PLAN_VERDICTS = ['PROFIT', 'NEAR_BREAKEVEN', 'LOSS', 'NO_SPEND', 'SPEND_NO_SALES', 'UNKNOWN'] as const;
export type PlanVerdict = (typeof PLAN_VERDICTS)[number];

export const BREAKEVEN_FLAGS = ['OK', 'LOSS_WITHOUT_PROMO', 'INSUFFICIENT_DATA'] as const;
export type BreakevenFlag = (typeof BREAKEVEN_FLAGS)[number];

export type Basis = 'ESTIMATED' | 'ACTUAL';

/** 订单利润的一个费用项（data-model C4）。成本类为负数，收入为正数。 */
export interface ComponentResult {
  feeKind: FeeKind;
  basis: Basis;
  amount: Dec;
  source: Source;
  params: Record<string, string>;
}

/** 一笔订单的利润结果（contracts/core.md） */
export interface OrderProfitResult {
  orderId: string;
  status: ProfitStatus;
  costMissing: boolean;
  promoPending: boolean;
  income: Dec;
  estimatedProfit: Dec;
  prePromoProfit: Dec;
  actualProfit: Dec | null;
  platformSettlementNet: Dec | null;
  components: ComponentResult[];
}

export interface RefundRateStats {
  /** 商品近 30 天退款率；没有订单时为 null */
  productRate: Dec | null;
  productSample: number;
  storeRate: Dec;
}
