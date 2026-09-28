/**
 * 007 AI 体检的类型（data-model §5、§6，contracts/checks.md）。
 * 金额、比率一律是 Decimal 字符串；报告里的数字只能来自 Fact.text（research R3）。
 */
export type DecimalString = string;

export const SEVERITIES = ['HIGH', 'MEDIUM', 'LOW', 'OK', 'INSUFFICIENT_DATA'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Category = 'PROFIT' | 'ROI' | 'CONVERSION' | 'AFTERSALES' | 'DATA_QUALITY';
export type FactKind = 'money' | 'roi' | 'pct' | 'count' | 'days' | 'date';

/** 结论涉及的对象；name 是真实名称，只在服务端使用（发给模型前换成代号） */
export interface SubjectRef {
  kind: 'STORE' | 'PRODUCT' | 'PLAN';
  storeId: string;
  id: string;
  name: string;
}

export interface Fact {
  /** 一次体检内唯一且稳定：F1、F2…（按 Finding 顺序编号） */
  key: string;
  kind: FactKind;
  raw: string;
  /** 按展示规则格式化后的文字，报告中唯一允许出现的数字来源 */
  text: string;
  /** 说明这个数字是什么，如「估算亏损」；发给模型时前面加上对象代号 */
  label: string;
  subject?: SubjectRef;
}

export interface Finding {
  checkId: string;
  category: Category;
  storeId: string | null;
  severity: Severity;
  subjects: SubjectRef[];
  facts: Fact[];
  insufficientReason?: string;
  /** 模板句式（contracts/checks.md），数字写成 {Fn} 占位符，名称是真实名称；不发给模型 */
  template: string;
}

export interface ReportIssue {
  checkId: string;
  severity: Severity;
  title: string;
  explanation: string;
  suggestion: string;
  factKeys: string[];
}

export interface Report {
  summary: string;
  issues: ReportIssue[];
  insufficient: Array<{ checkId: string; storeName: string | null; reason: string }>;
  period: { from: string; to: string; compareFrom?: string; compareTo?: string };
  generator: 'LLM' | 'TEMPLATE';
  generatedAt: string;
}

/** 代号表：只保存在服务端（DiagnosisRun.aliasMap），用于还原和审计 */
export interface AliasMap {
  /** platformLabel：店铺所在平台的显示名（009，发给模型时保留，不是隐私信息） */
  stores: Record<string, { storeId: string; name: string; platformLabel?: string }>;
  products: Record<string, { storeId: string; id: string; name: string }>;
  plans: Record<string, { storeId: string; id: string; name: string }>;
}

/** 清单的输入（由 gather 从 006 查询层取得，research R2） */
export interface StoreCheckInput {
  storeId: string;
  storeName: string;
  hasAnyData: boolean;
  current: { income: DecimalString; combinedProfit: DecimalString; margin: DecimalString | null };
  compare: { income: DecimalString; combinedProfit: DecimalString } | null;
  products: Array<{ productId: string; name: string; income: DecimalString; combinedProfit: DecimalString }>;
  costCoverage: DecimalString | null;
  missingCostProductCount: number;
  sellerFeeMissing: boolean;
  hasPromoData: boolean;
  plans: Array<{
    planId: string;
    name: string;
    spend: DecimalString;
    actualRoi: DecimalString | null;
    breakevenRoi: DecimalString | null;
    verdict: string;
    estimatedLoss: DecimalString | null;
    suggestedMinRoi: DecimalString | null;
  }>;
  lossWithoutPromoProducts: Array<{ productId: string; name: string; prePromoMargin: DecimalString | null }>;
  /** null 表示本期没有商品日数据（ProductDaily） */
  funnel: Array<{ productId: string; name: string; visitors: number; paidBuyers: number }> | null;
  funnelCompare: { visitors: number; paidBuyers: number } | null;
  refunds: Array<{ productId: string; name: string; orders: number; refundOrders: number }>;
  refundCompare: { orders: number; refundOrders: number } | null;
  syncStale: Array<{ kind: string; kindLabel: string; lastSuccessAt: string | null }>;
  variance: Array<{ feeKind: string; label: string; estimated: DecimalString; actual: DecimalString }>;
  rebuilding: boolean;
}

export interface CheckInput {
  periodDays: number;
  hasCompare: boolean;
  stores: StoreCheckInput[];
}
