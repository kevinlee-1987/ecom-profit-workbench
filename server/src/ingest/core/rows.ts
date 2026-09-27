import type { RefundType } from '../../profit/core/types.js';

/**
 * 各类报表解析后的标准行（ReportSpec.rowSchema 的输出），与平台无关。
 * 字段满足 005 data-model A1–A3；金额用 Decimal 字符串，日期 bizDate 为 YYYY-MM-DD（Asia/Shanghai）。
 */
export interface OrderRow {
  orderNo: string;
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
