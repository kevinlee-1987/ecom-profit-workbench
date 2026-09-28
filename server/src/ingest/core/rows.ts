import type { RefundType } from '../../profit/core/types.js';

/**
 * 各类报表解析后的标准行（ReportSpec.rowSchema 的输出），与平台无关。
 * 字段满足 005 data-model A1–A3；金额用 Decimal 字符串，日期 bizDate 为 YYYY-MM-DD（Asia/Shanghai）。
 */
export interface OrderRow {
  orderNo: string;
  /** 009：子订单号（报表规格提供子订单号列时有值）；拼多多一笔订单一行，为空字符串或不填 */
  lineNo?: string;
  orderedAt: Date;
  paidAt: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
  /** 收货时间来源：报表中的收货时间列，或由「已收货」类订单状态推出【M0 确认】 */
  receivedAtSource: 'COLUMN' | 'STATUS' | null;
  productId: string;
  skuId: string;
  merchantCode: string | null;
  categoryId: string | null;
  productName: string | null;
  skuSpec: string | null;
  quantity: number;
  /** 卖家实际收入口径（005 A1，M0 校准来源列） */
  sellerIncome: string;
  /** 只保留省份（宪章原则 I） */
  province: string;
  rawStatus: string;
  orderStatusUnrecognized: boolean;
  rawRefundStatus: string | null;
  /** 只在退款完成后有值；无法识别时为 null，并置 refundStatusUnrecognized（FR-014） */
  refundType: RefundType | null;
  refundAmount: string | null;
  refundedAt: Date | null;
  goodsReturned: boolean | null;
  refundStatusUnrecognized: boolean;
  bizDate: string;
}

/** 资金明细 / 对账单的一条流水（005 A2）。金额收入为正、扣费为负 */
export interface BillRow {
  flowNo: string;
  orderNo: string | null;
  /** 平台原始类型，FeeKind 在 005 中映射 */
  rawType: string;
  /** 账单类型映射表中没有这个类型（告警，M0 校准） */
  rawTypeUnrecognized: boolean;
  amount: string;
  occurredAt: Date;
  /** occurredAt 所在日（Asia/Shanghai） */
  bizDate: string;
}

/** 推广计划类型：取值由平台注册表的 planTypes 决定（009），拼多多为 FULL_SITE / SEARCH / SCENE */
export type PlanType = string;

/** 推广计划 × 商品 × 日（005 A3）。planType 取报表的 subKind */
export interface PromoRow {
  planId: string;
  planName: string;
  planType: PlanType;
  productId: string;
  bizDate: string;
  spend: string;
  /** 推广成交额 */
  gmv: string;
}

/** 商品 × 日的漏斗指标（003 FR-017，供 006 使用）。计数类字段为 int ≥ 0 */
export interface ProductDailyRow {
  productId: string;
  bizDate: string;
  visitors: number;
  orderBuyers: number;
  paidBuyers: number;
  paidUnits: number;
  paidAmount: string;
}
