/**
 * 体检清单的默认阈值（contracts/checks.md）。这是**初始默认值**【M0 校准】：
 * 用真实（脱敏）数据校准后，同时修改 contracts/checks.md、本文件、模板句式和单元测试（007 T055）。
 */
export const THRESHOLDS = {
  /** 综合利润较对比期下降比例 */
  profitTrend: { high: '0.5', medium: '0.2' },
  /** 亏损商品合计占本期销售额的比例，达到即 HIGH */
  lossProductsHighShare: '0.05',
  costCoverage: { high: '0.8', medium: '0.95' },
  lowPayConv: { minVisitors: 100, ratio: '0.5' },
  /** 店铺支付转化率相对下降比例 */
  convTrendDrop: '0.2',
  refund: { minOrders: 20, mult: '1.5', plusPts: '0.05', highMult: '2' },
  /** 店铺退款率上升的百分点 */
  refundTrendPts: '0.03',
  variance: { minAmount: '50', medium: '0.1', high: '0.3' },
  /** 每类最多列出的对象数 */
  listLimit: 5,
  /** 每个 Finding 最多的 Fact 数 */
  maxFacts: 30,
} as const;

export type Thresholds = typeof THRESHOLDS;
