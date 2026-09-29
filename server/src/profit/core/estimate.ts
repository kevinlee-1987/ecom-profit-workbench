import { D, sum, type Dec } from '../../shared/decimal.js';
import { ProfitInputError } from './errors.js';
import { resolveFeeRules } from './fee-rules.js';
import { matchCost } from './match-cost.js';
import { shareOfOrder, type LineShare } from './order-lines.js';
import { pickRefundRate } from './refund-rate.js';
import { component, round4, str, withTotals } from './result.js';
import type { CostRecordInput, FeeRuleInput, OrderInput, SellerFeeInput } from './schemas.js';
import { resolveSellerFee } from './seller-fee.js';
import { PLATFORM_FEE_KINDS, type ComponentResult, type FeeKind, type OrderProfitResult, type RefundRateStats } from './types.js';

export interface EstimateContext {
  costs: readonly CostRecordInput[];
  /** 适配器默认值（origin = DEFAULT）与租户覆盖值（origin = OVERRIDE）的合集 */
  feeRules: readonly FeeRuleInput[];
  sellerFee: SellerFeeInput;
  refundStats: RefundRateStats;
  /** 退款时平台会返还的费用类型【M0 校准】，由平台适配器提供；缺省为技术服务费和类目扣点 */
  refundableFeeKinds?: readonly FeeKind[];
  /** 009：店铺类型（按店铺类型的费率覆盖只对同类型的店生效） */
  shopType?: string | null;
  /** 009：一笔订单有多行时这一行的位置；按单收取的费用按各行成交收入比例分到行。只有一行时不传 */
  line?: LineShare;
}

const DEFAULT_REFUNDABLE: readonly FeeKind[] = ['TECH_SERVICE', 'COMMISSION'];

/**
 * 计算一笔已支付订单的预估利润（FR-001..006、FR-008，data-model F 的「预估」列）。
 * 此时还没有推广费（promoPending = true），推广份额由 computeOrder 加入。
 */
export function estimateOrder(o: OrderInput, ctx: EstimateContext): OrderProfitResult {
  if (!o.paidAt) throw new ProfitInputError('订单', 'paidAt', o.orderNo, '未支付订单不计算利润');

  const qty = new D(o.quantity);
  const income = round4(o.sellerIncome);
  const components: ComponentResult[] = [
    component('INCOME', income, 'ORDER', { sellerIncome: str(o.sellerIncome), qty: String(o.quantity) }),
  ];

  // 商品成本：匹配不到时标记成本缺失，其他项照常计算（不变量 4）
  const matched = matchCost(o, ctx.costs);
  if (matched) {
    components.push(
      component('GOODS_COST', matched.unitCost.times(qty).negated(), 'COST_TABLE', {
        costRecordId: matched.id,
        keyType: matched.keyType,
        unitCost: str(matched.unitCost),
        qty: String(o.quantity),
      }),
    );
  }

  // 平台费用：按费率规则估算
  const rules = resolveFeeRules(
    o,
    ctx.feeRules.filter((r) => r.origin === 'OVERRIDE'),
    ctx.feeRules.filter((r) => r.origin === 'DEFAULT'),
    ctx.shopType ?? null,
  );
  for (const kind of PLATFORM_FEE_KINDS) {
    const rule = rules.get(kind);
    if (!rule) continue;
    // 每单固定的费用按行分摊，按成交额比例的费用本来就只算这一行的收入
    const amount = rule.method === 'RATE_OF_INCOME' ? income.times(rule.value) : rule.method === 'FIXED_PER_ORDER' ? shareOfOrder(rule.value, ctx.line) : rule.value;
    components.push(
      component(kind, amount.negated(), 'FEE_RULE', {
        feeRuleId: rule.id,
        origin: rule.origin,
        method: rule.method,
        value: str(rule.value),
        calibrated: String(rule.calibrated),
      }),
    );
  }

  // 卖家费用：面单每单一票，包材赠品按件
  const sf = resolveSellerFee(ctx.sellerFee, o.productId, o.orderedAt);
  const sfParams = (f: typeof sf.waybillPerOrder) => ({
    scope: f.scope,
    sellerFeeRowId: f.rowId ?? '',
    configured: String(sf.configured),
  });
  components.push(
    component('WAYBILL', shareOfOrder(sf.waybillPerOrder.value, ctx.line).negated(), 'SELLER_CONFIG', {
      ...sfParams(sf.waybillPerOrder),
      waybillPerOrder: str(sf.waybillPerOrder.value),
    }),
    component('PACKAGING', sf.packagingPerUnit.value.times(qty).negated(), 'SELLER_CONFIG', {
      ...sfParams(sf.packagingPerUnit),
      packagingPerUnit: str(sf.packagingPerUnit.value),
      qty: String(o.quantity),
    }),
  );

  // 预估售后损耗 = 退款率 × (成交收入 − 可退还的平台费)；成本、面单、包材已经扣过，不重复计算
  const refundable = new Set(ctx.refundableFeeKinds ?? DEFAULT_REFUNDABLE);
  const refundableFees = sum(
    components.filter((c) => refundable.has(c.feeKind) && c.feeKind !== 'INCOME').map((c) => c.amount.negated()),
  );
  const base: Dec = D.max(income.minus(refundableFees), 0);
  const { rate, scope, sample } = pickRefundRate(ctx.refundStats);
  components.push(
    component('REFUND_LOSS_EST', rate.times(base).negated(), 'HISTORICAL_RATE', {
      refundRate: str(rate),
      sampleSize: String(sample),
      scope,
      base: str(base),
    }),
  );

  return withTotals({
    orderId: o.id,
    status: o.receivedAt ? 'PENDING_SETTLEMENT' : 'ESTIMATED',
    costMissing: matched === null,
    promoPending: true,
    income,
    estimatedProfit: new D(0),
    prePromoProfit: new D(0),
    actualProfit: null,
    platformSettlementNet: null,
    components,
  });
}
