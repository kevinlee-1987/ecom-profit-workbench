# Contract: 利润计算核心（纯函数）

位置：`server/src/profit/core/`。所有函数都是纯函数：不访问数据库和队列，不读取系统时钟，时间由调用方传入。
金额与比率使用 `Decimal`（decimal.js），不允许出现 `number` 类型的金额（宪章原则 III）。

```ts
// ---- 输入 ----
interface OrderInput      { /* 字段同 data-model A1，已通过 zod 校验 */ }
interface CostRecordInput { /* A4 */ }
interface FeeRuleInput    { /* B1 与适配器默认值合并后的结果 */ }
interface SellerFeeInput  { /* B2 */ }
interface PromoDailyInput { /* A3 */ }
interface BillFlowInput   { /* A2，feeKind 已由适配器映射 */ }

interface RefundRateStats { productRate: Decimal | null; productSample: number; storeRate: Decimal }

// ---- 输出 ----
interface ComponentResult {
  feeKind: FeeKind; basis: 'ESTIMATED' | 'ACTUAL';
  amount: Decimal; source: Source; params: Record<string, string>;
}
interface OrderProfitResult {
  orderId: string; status: ProfitStatus; costMissing: boolean; promoPending: boolean;
  income: Decimal; estimatedProfit: Decimal; prePromoProfit: Decimal;
  actualProfit: Decimal | null; platformSettlementNet: Decimal | null;
  components: ComponentResult[];
}

// ---- 函数 ----
/** FR-001..006, FR-008：计算预估利润；此时还没有 PROMO 项（promoPending = true），需再调用 allocatePromo */
function estimateOrder(o: OrderInput, ctx: {
  costs: CostRecordInput[]; feeRules: FeeRuleInput[]; sellerFee: SellerFeeInput; refundStats: RefundRateStats;
}): OrderProfitResult;

/** FR-002：按 商家编码 > SKU ID > 商品 ID 匹配；同一个键下店铺级优先于共用；取 orderedAt 时刻生效的成本 */
function matchCost(o: Pick<OrderInput, 'storeId'|'merchantCode'|'skuId'|'productId'|'orderedAt'>,
  costs: CostRecordInput[]): CostRecordInput | null;

/** FR-007：把一个商品当日的推广花费按订单收入比例分摊，使用最大余数法，最小单位 0.0001 */
function allocatePromo(spend: Decimal, orders: { orderId: string; income: Decimal }[]):
  { allocations: Map<string, Decimal>; unallocated: Decimal };

/** FR-014, R11：用账单流水对账，生成 ACTUAL 口径的费用项 */
function reconcileOrder(current: OrderProfitResult, flows: BillFlowInput[]): OrderProfitResult;

/** FR-017：按退款类型冲回 */
function applyRefund(current: OrderProfitResult, o: OrderInput, sellerFee: SellerFeeInput): OrderProfitResult;

/** FR-009, FR-010, R8：计算商品保本 ROI */
function productBreakeven(rows: { skuId: string; income: Decimal; prePromoProfit: Decimal }[]):
  { margin: Decimal | null; breakevenRoi: Decimal | null;
    flag: 'OK' | 'LOSS_WITHOUT_PROMO' | 'INSUFFICIENT_DATA'; skuDetail: unknown[] };

/** FR-011..013, R8：计划盈亏判定 */
function planVerdict(plan: { spend: Decimal; items: { productId: string; gmv: Decimal }[] },
  margins: Map<string, Decimal | null>): {
    actualRoi: Decimal | null; breakevenRoi: Decimal | null; verdict: PlanVerdict;
    estimatedLoss: Decimal | null; suggestedMinRoi: Decimal | null; lossPer100: Decimal | null;
    lossWithoutPromo: boolean };   // Σ(推广成交额 × 利润率) ≤ 0（计划所推商品整体上不推广也亏损）时：verdict = LOSS，breakevenRoi 与 suggestedMinRoi 为空，lossWithoutPromo = true，估算亏损照常 = 花费 − Σ(推广成交额 × 利润率)

/** R15：订单利润的唯一入口。从输入整体推导，依次执行 estimate → 加推广份额 → applyRefund → reconcileOrder */
function computeOrder(input: {
  order: OrderInput; costs: CostRecordInput[]; feeRules: FeeRuleInput[]; sellerFee: SellerFeeInput;
  refundStats: RefundRateStats; promoShare: Decimal | null; /* null 表示当日推广报表尚未同步 */
  billFlows: BillFlowInput[];
}): OrderProfitResult;

/** FR-018：校验状态迁移是否合法，非法迁移直接抛错（ESTIMATED → ACTUAL 不合法） */
function transition(from: ProfitStatus, to: ProfitStatus): void;
```

## 不变量（每条都要有测试覆盖）

1. `allocatePromo` 的所有分摊之和加上未分摊部分，必须严格等于 spend。
2. `estimatedProfit = Σ ESTIMATED components`；`prePromoProfit` 等于前者减去 PROMO 项。
3. `reconcileOrder` 之后，`platformSettlementNet = Σ flows.amount`（SC-002）。
4. `costMissing = true` 时，结果中不会出现 GOODS_COST 项，但其他费用项照常计算。
5. `planVerdict` 在 spend = 0 或 gmv = 0 时不做除法（US2 场景 4）；Σ(推广成交额 × 利润率) ≤ 0 时不做除法，按上面的规则返回 LOSS 且 lossWithoutPromo = true。
6. 同样的输入必须得到同样的输出（确定性），这是金样本测试可重复的前提。`computeOrder` 的结果与订单当前状态无关。
7. 账单流水存在、但订单尚未确认收货时，`computeOrder` 的事件路径是 ESTIMATED → PENDING_SETTLEMENT → ACTUAL。
