/** 各平台通用的费用项名称；平台可以按自己的叫法覆盖（009 FR-027） */
export const COMMON_FEE_LABELS: Readonly<Record<string, string>> = {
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
};

export const commonFeeLabel = (feeKind: string): string => COMMON_FEE_LABELS[feeKind] ?? feeKind;
