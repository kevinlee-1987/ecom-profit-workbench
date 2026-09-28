---
description: "Task list for 005-profit-engine"
---

# Tasks: 利润引擎（预估 / 对账 / 冲回 + 保本 ROI）

**Input**: Design documents from `/specs/005-profit-engine/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 III 要求利润引擎和保本 ROI 必须有单元测试并用 M0 金样本校准；
原则 II 要求跨租户负向测试。每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：M0 前可以执行。默认费率（T027）、退款类型映射（T065 复用 003 T032）先放占位值并标注【M0 校准】，不得在面向卖家的界面中表述为已校准；金样本测试（T034）在没有样本时自动跳过。按宪章实现顺序最先做。

**Organization**: 每个故事分成两段：
- **核心**：纯函数加单元测试，只依赖 Phase 1 和 2A，不依赖任何上游功能
- **接入**：数据库、队列和服务层，依赖 Phase 2B，而 2B 又依赖 001/003/004 的表先落地

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: 所属用户故事（US1–US5）
- 路径都相对仓库根目录；`server/` 是 pnpm workspace 中的包（plan R1）

---

## Phase 1: Setup（共享基础）

**Purpose**: 初始化 monorepo 和 server 包

- [X] T001 创建 `pnpm-workspace.yaml`（包含 `server`、`web`）、根目录 `package.json`（脚本 `test`、`lint`、`typecheck` 转发到各包）和 `.nvmrc`（Node 24，开工时的 LTS，见 research R14）
- [X] T002 创建 `server/package.json`，依赖 prisma、@prisma/client、bullmq、ioredis、decimal.js、zod、vitest。版本先用 Context7 核对当时最新的稳定版再锁定（research R14）；脚本包含 `test`、`test:golden`、`test:integration`、`prisma`
- [X] T003 [P] 创建 `server/tsconfig.json`，开启 `strict: true` 和 `noUncheckedIndexedAccess: true`；创建 `server/eslint.config.js`，把 `@typescript-eslint/no-explicit-any` 设为 error，并用 `no-restricted-syntax` 禁止在 `server/src/profit/**` 中把金额字段转成 number：只拦截参数标识符以 `Amount`、`Income`、`Cost`、`Spend`、`Gmv`、`Profit`、`Rate` 结尾的 `parseFloat(...)` / `Number(...)` 调用，`quantity`、`count` 等整数字段不受限制
- [X] T004 [P] 创建 `server/vitest.config.ts`，分 `unit`（`tests/unit/**`）、`golden`（`tests/golden/**`）、`integration`（`tests/integration/**`）三个 project；integration 使用 `DATABASE_URL_TEST` 和 `REDIS_URL_TEST`
- [X] T005 [P] 创建 `server/docker-compose.test.yml`（postgres:16、redis:7，端口与 `.env.example` 一致）和 `server/.env.example`

---

## Phase 2A: Foundational — 核心基础（不依赖上游）

**Purpose**: 所有故事的「核心」部分共用的类型、精确计算工具、输入校验和测试数据构造器

- [X] T006 [P] 实现 `server/src/shared/decimal.ts`：全局 Decimal 配置（precision 40，ROUND_HALF_UP）；`money(str)`；`sum(list)`；`largestRemainder(total, weights, unit = '0.0001')`，返回的各份之和必须严格等于 total，权重全为 0 时全部作为未分摊部分返回；展示取整 `fmtMoney`（2 位）、`fmtRoi`（2 位）、`fmtPct`（1 位百分比），对应 FR-023
- [X] T007 [P] 编写 `server/tests/unit/shared/decimal.test.ts`：最大余数法在 1000 组随机输入下合计都严格相等；权重全为 0；total 为 0；展示取整的边界值（0.005 → 0.01）
- [X] T008 [P] 定义 `server/src/profit/core/types.ts` 中的枚举和结果类型，与 contracts/core.md 一致：FeeKind `INCOME, GOODS_COST, TECH_SERVICE, COMMISSION, SHIPPING_INSURANCE, WAYBILL, PACKAGING, PROMO, REFUND_LOSS_EST, REFUND_REVERSAL, OTHER`；RefundType `BEFORE_SHIP, REFUND_ONLY, RETURN_REFUND, PARTIAL`；ProfitStatus `ESTIMATED, PENDING_SETTLEMENT, ACTUAL, REVERSED`；Source `ORDER, COST_TABLE, FEE_RULE, SELLER_CONFIG, PROMO_REPORT, HISTORICAL_RATE, BILL, REFUND`（`ORDER` 在实现时补充：预估成交收入的来源）；PlanVerdict `PROFIT, NEAR_BREAKEVEN, LOSS, NO_SPEND, SPEND_NO_SALES, UNKNOWN`；BreakevenFlag `OK, LOSS_WITHOUT_PROMO, INSUFFICIENT_DATA`；以及 `ComponentResult`、`OrderProfitResult`
- [X] T009 实现 `server/src/profit/core/schemas.ts` 和 `server/src/profit/core/errors.ts`，依赖 T008：
  - 用 zod 定义 OrderInput、CostRecordInput、FeeRuleInput、SellerFeeInput、PromoDailyInput、BillFlowInput，字段与 data-model A1–A4、B1–B2 一致，金额字段为 string 并转成 Decimal
  - 约束原文照写：「quantity ≥ 1；unitCost ≥ 0；returnRecoveryRatio ∈ [0,1]；FeeRule.value ≥ 0」，CostRecord 的「keyType ∈ {MERCHANT_CODE, SKU_ID, PRODUCT_ID}；SKU_ID 和 PRODUCT_ID 必须有 storeId」
  - `ProfitInputError { entity, field, recordId }`，message 必须能读懂，例如「订单 {orderNo} 缺少字段 sellerIncome」
- [X] T010 编写 `server/tests/unit/profit/schemas.test.ts`：每个实体缺少必填字段时，抛出的 ProfitInputError 带正确的 entity 和 field
- [X] T011 实现 `server/src/profit/core/state-machine.ts` 的 `transition(from, to)`，依赖 T008，只允许以下迁移：ESTIMATED→PENDING_SETTLEMENT、PENDING_SETTLEMENT→ACTUAL、ESTIMATED/PENDING_SETTLEMENT/ACTUAL→REVERSED，其他迁移一律抛错（「不允许 ESTIMATED 直接变为 ACTUAL」）；同时编写 `server/tests/unit/profit/state-machine.test.ts`，覆盖所有合法和非法组合
- [X] T012 实现 `server/tests/fixtures/profit/builders.ts`（依赖 T008、T009）：`order()`、`cost()`、`feeRule()`、`sellerFee()`、`promo()`、`billFlow()` 构造器，带合理默认值，金额一律用字符串

**Checkpoint**: 各故事的「核心」段可以开始，且可以并行

---

## Phase 2B: Foundational — 持久化与编排基础

**⛔ 依赖**：001 的 Tenant/Store 表（没落地时，tenantId/storeId 先建成 String 列、不加外键，001 落地后补一次外键迁移）；
003 的 Order、BillFlow、PromoDaily 表；004 的 CostRecord 表，字段要求见 data-model A 节

- [X] T013 实现 `server/src/shared/tenant/scope.ts`（`TenantScope { tenantId }`）和 `server/src/shared/tenant/prisma-guard.ts`：一个 Prisma Client Extension，对带 tenantId 字段的模型执行 find/update/delete/count/aggregate 时，where 中缺少 tenantId 就抛 `TenantScopeError`（research R12）
- [X] T014 [P] 编写 `server/tests/unit/shared/prisma-guard.test.ts`：缺少 tenantId 的查询抛错；带 tenantId 的查询放行
- [X] T015 在 `server/prisma/schema.prisma` 中新增 StoreProfitState、ProfitRun、OrderProfit、OrderProfitComponent、OrderProfitEvent，字段与 data-model C1–C5 一致：
  - 金额 `@db.Decimal(18,4)`，比率 `@db.Decimal(12,8)`
  - 所有表都有 `tenantId`，建以 tenantId 开头的复合索引
  - 唯一键「(runId, orderId)」和「同一订单同一 feeKind 同一 basis 只能有一条」
  - 执行 `pnpm --filter server prisma migrate dev --name profit_base`（禁止用 db push）
- [X] T016 实现 `server/src/profit/repo/inputs.repo.ts`，依赖 T013：从 003/004 的表读取输入并通过 T009 的 schema 校验，函数第一个参数都是 TenantScope；订单 `refundStatusUnrecognized = true` 且 `refundType` 为空时按 `REFUND_ONLY` 计（003 入库保留原值，口径与 `mapRefundType()` 一致）
- [X] T017 实现 `server/src/profit/repo/order-profit.repo.ts`，依赖 T015：
  - `saveResults(scope, runId, results[], jobId)`：在一个事务里 upsert OrderProfit，替换 components，状态或利润有变化时写一条 OrderProfitEvent（before/after）并把 calcVersion 加 1
  - `getActiveRunId(scope, storeId)`
- [X] T018 实现 `server/src/profit/jobs/queue.ts`：
  - 创建队列 `profit`
  - 用 zod 定义 contracts/jobs.md 中全部任务的 payload
  - 按 contracts/jobs.md 的格式生成 jobId，如 `recalc:{storeId}:{dateFrom}:{dateTo}`
  - 失败策略：ProfitInputError 不重试并告警，其他错误指数退避重试 3 次
- [X] T019 [P] 实现 `server/src/profit/jobs/store-lock.ts`：用 Redis `SET lock:profit:{storeId} NX PX` 加锁，拿不到锁时延迟 5–30 秒随机重试（research R7）
- [X] T020 [P] 实现 `server/src/profit/jobs/guard.ts`：执行前校验 storeId 属于 payload.tenantId，不属于就抛 UnrecoverableError，不写入任何数据
- [X] T021 实现 `server/src/worker.ts`：注册各 processor，每个任务都用 store-lock 和 guard 包一层，并输出结构化日志 `{jobName, tenantId, storeId, durationMs, ordersTouched, outcome}`

**Checkpoint**: 各故事的「接入」段可以开始

---

## Phase 3: User Story 1 - 查看订单预估利润 (Priority: P1) 🎯 MVP

**Goal**: 每笔已支付订单都有预估利润和可追溯的费用拆解，能按日、商品、店铺汇总，并显示成本覆盖率

**Independent Test**: 用 fixture 灌入订单、成本、费率和推广数据，逐单比对预估利润及费用拆解；有 M0 样本时再跑金样本测试

### 核心 — 测试先行

- [X] T022 [P] [US1] 编写 `server/tests/unit/profit/match-cost.test.ts`：
  - US1-2：成本 9/10 从 20 改为 22 时，9/5 的订单取 20，9/15 的订单取 22
  - US1-4：商家编码优先于 SKU ID
  - SKU ID 优先于商品 ID；只有商品级成本时，该商品下所有 SKU 都匹配到它
  - 店铺级成本优先于跨店成本
  - 三种键都匹配不到时返回 null
- [X] T023 [P] [US1] 编写 `server/tests/unit/profit/fee-rules.test.ts`：覆盖优先级「店铺 + 类目覆盖 > 店铺覆盖 > 类目覆盖 > 适配器默认值」，以及按 effectiveFrom 取值
- [X] T024 [P] [US1] 编写 `server/tests/unit/profit/estimate.test.ts`：
  - US1-1：每个费用项都有 source 和 params
  - US1-3：成本缺失时 `costMissing = true`，不出现 GOODS_COST 项，其他项照常计算
  - quantity = 3 时成本和包材按 3 件计算，面单只算 1 票
  - 商品覆盖行只填了面单时，包材和可回收比例逐字段回退到店铺默认值（B2）
  - 0 元订单不报错
  - 商品样本 ≥ 30 单时用商品退款率，少于 30 单时用店铺退款率（FR-006）
  - 预估售后损耗 = 退款率 × (成交收入 − 可退还平台费)，不重复扣成本
  - 不变量 2：estimatedProfit 等于各 ESTIMATED 项之和，prePromoProfit 等于前者减去 PROMO 项
- [X] T025 [P] [US1] 编写 `server/tests/unit/profit/allocate-promo.test.ts`：按订单收入比例分摊；不变量 1（分摊之和加未分摊部分严格等于 spend）；商品当日没有订单时全部进入 unallocated
- [X] T026 [P] [US1] 编写 `server/tests/unit/profit/compute-order.test.ts`：同样的输入得到同样的输出（不变量 6）；对当前状态为 ACTUAL 或 REVERSED 的订单重新调用，结果只由输入决定、与当前状态无关；`promoShare = null` 时 `promoPending = true` 且不出现 PROMO 项

### 核心 — 实现

- [X] T027 [P] [US1] 实现 `server/src/adapters/pdd/fee-defaults.ts`：TECH_SERVICE `RATE_OF_INCOME 0.006`、COMMISSION `RATE_OF_INCOME 0`、SHIPPING_INSURANCE `FIXED_PER_ORDER`（先放占位值），每条带 effectiveFrom，文件头注明「M0 校准」
- [X] T028 [P] [US1] 实现 `server/src/profit/core/match-cost.ts` 的 `matchCost()`，让 T022 通过
- [X] T029 [P] [US1] 实现 `server/src/profit/core/fee-rules.ts` 的 `resolveFeeRules(order, overrides, defaults)`，让 T023 通过
- [X] T030 [P] [US1] 实现 `server/src/profit/core/refund-rate.ts`：根据近 30 天订单计算 RefundRateStats（productRate、productSample、storeRate）
- [X] T031 [US1] 实现 `server/src/profit/core/estimate.ts` 的 `estimateOrder()`，按 data-model F 节的预估列计算，依赖 T028–T030，让 T024 通过
- [X] T032 [P] [US1] 实现 `server/src/profit/core/allocate-promo.ts` 的 `allocatePromo()`，基于 `largestRemainder`，让 T025 通过
- [X] T033 [US1] 实现 `server/src/profit/core/compute-order.ts` 的 `computeOrder()`（contracts/core.md、research R15）：本阶段依次执行 estimateOrder → 加入 promoShare 作为 PROMO 项；预留退款与对账两步的调用位置（由 T066、T056 接入），让 T026 通过
- [X] T034 [US1] 实现 `server/tests/golden/m0.test.ts`：读取 `m0-validation/samples/*/`（inputs 和 expected.json），断言 SC-001「店铺月合计差异 ≤ 1%，逐单差异 ≤ 0.01 元的订单占比 ≥ 99%」；目录不存在时打印 `SKIPPED: no M0 samples` 并通过

### 接入（依赖 Phase 2B）

- [X] T035 [US1] 在 `server/prisma/schema.prisma` 中新增 FeeRule（B1，只存租户覆盖）、UnallocatedPromo（C7）、ProfitDaily（C8，`dateBasis ORDER_DATE / SETTLEMENT_DATE`），然后执行 `prisma migrate dev --name profit_us1`。SellerFeeConfig 由 004 创建，这里只读取
- [X] T036 [P] [US1] 实现 `server/src/profit/repo/fee-config.repo.ts`（FeeRule、SellerFeeConfig 读写）和 `server/src/profit/repo/profit-daily.repo.ts`（按 (runId, storeId, bizDate, dateBasis) 替换写入）
- [X] T037 [US1] 实现 `server/src/profit/jobs/recalc-orders.ts`：读取受影响订单的全部输入（订单、成本、费率、卖家配置、退款率、推广份额、账单流水）→ 调用 computeOrder → 保存。不按当前状态分支；新旧结果不同时由 repo 写事件（新旧状态不同时 reason 为 `recalc`）
- [X] T038 [US1] 实现 `server/src/profit/jobs/allocate-promo.ts`：按 (商品, 日期) 汇总 PromoDaily 的 spend，调用 allocatePromo，写入 UnallocatedPromo，并对该店铺该日的全部订单（包括当日没有推广记录的商品）用新的推广份额调用 computeOrder，从而清除 `promoPending`（没有推广的商品份额为 0）
- [X] T039 [US1] 实现 `server/src/profit/jobs/aggregate-daily.ts` 的 ORDER_DATE 口径：`costMissing = true` 的订单不计入利润合计，但计入 orderCount 和 costMissingCount；计算 costCoverage = 有成本订单成交额 ÷ 总成交额；店铺级行（productId 为空）包含 UnallocatedPromo
- [X] T040 [US1] 实现 `server/src/profit/jobs/events.ts`：通过 `shared/events.ts` 的 `subscribe` 在队列 `profit-events` 上订阅 `ingest.completed`（ORDER、PROMO）和 `config.changed`，按 contracts/jobs.md 的链式顺序入队 recalc-orders → allocate-promo → aggregate-daily
- [X] T041 [P] [US1] 实现 `server/src/profit/services/profit-query.service.ts` 的 summary、products、orders 查询，按 contracts/profit-api.md 的格式返回，金额以字符串输出，按 activeRunId 过滤，并返回 missingCostProducts 列表（SC-006）；另外导出函数 `missingCostSkus(scope, storeId, from?, to?)`，返回 `[{productId, skuId, merchantCode, productName, skuSpec, orderCount, income}]`，按 income 从高到低排序，供 004 US3 使用
- [X] T042 [P] [US1] 实现 `server/src/profit/services/config.service.ts`：fee-rules 的 GET/PUT（seller-fee 已移到 004）；GET 标明每条规则来自适配器默认值还是租户覆盖；PUT 后发出 `config.changed`（what = FEE_RULE）
- [X] T043 [US1] 编写 `server/tests/integration/profit/us1-estimate.test.ts`：灌入合成数据 → 发出 ingest.completed → ProfitDaily 和订单利润都正确；从发出事件到 ProfitDaily 写入完成 ≤ 60 秒（SC-003 在测试环境下的代理指标），并在 worker 日志中输出 `profit.freshness_ms`；同一份报表灌两次合计不变（FR-022）
- [X] T044 [US1] 编写 `server/tests/integration/profit/tenant-isolation.test.ts`：租户 B 的 scope 读不到租户 A 的数据；伪造 tenantId 的任务执行失败且没有写入任何行；repo 调用漏写 tenantId 时被 guard 拦下

**Checkpoint**: US1 可以独立验证，这就是 MVP

---

## Phase 4: User Story 2 - 找出亏钱的推广计划 (Priority: P2)

**Goal**: 按商品算出保本 ROI，并对每个推广计划给出盈亏判定、估算亏损和建议

**Independent Test**: 给定商品利润率和计划的花费、成交额，检查保本 ROI、判定结果和估算亏损

### 核心 — 测试先行

- [X] T045 [P] [US2] 编写 `server/tests/unit/profit/breakeven.test.ts`：
  - US2-1：成交价 50、推广前利润 12.5 → 保本 ROI 4.00
  - US2-3：利润率 ≤ 0 → LOSS_WITHOUT_PROMO，breakevenRoi 为空
  - 两个 SKU 的利润率按成交额加权
  - 统计窗口内没有有成本的订单 → INSUFFICIENT_DATA
- [X] T046 [P] [US2] 编写 `server/tests/unit/profit/plan-verdict.test.ts`：
  - US2-2：花费 1000、成交额 3000、利润率 25% → LOSS，estimatedLoss 250.00，lossPer100 25.00，suggestedMinRoi 4.00
  - US2-4：spend = 0 → NO_SPEND；gmv = 0 → SPEND_NO_SALES，不做除法（不变量 5）
  - 与保本 ROI 相差 ±10% 以内 → NEAR_BREAKEVEN
  - 多商品计划按推广成交额加权（FR-013、research R8）；商品利润率未知 → UNKNOWN
  - Σ(gmv × 利润率) ≤ 0 → LOSS，lossWithoutPromo = true，breakevenRoi 和 suggestedMinRoi 为空，estimatedLoss = spend − Σ(gmv × 利润率)（不做除法）

### 核心 — 实现

- [X] T047 [P] [US2] 实现 `server/src/profit/core/breakeven.ts` 的 `productBreakeven()`：利润率 = Σ推广前利润 ÷ Σ收入，只统计有成本的订单，让 T045 通过
- [X] T048 [P] [US2] 实现 `server/src/profit/core/plan-verdict.ts` 的 `planVerdict()`：计划保本 ROI = Σgmv ÷ Σ(gmv × 利润率)；估算亏损 = spend − Σ(gmv × 利润率)；建议最低 ROI 向上取 2 位小数；lossPer100 = estimatedLoss ÷ spend × 100（仅 LOSS / SPEND_NO_SALES）；Σ(gmv × 利润率) ≤ 0 时按 contracts/core.md 的规则设置 lossWithoutPromo，让 T046 通过

### 接入（依赖 Phase 2B 和 T035）

- [X] T049 [US2] 在 `server/prisma/schema.prisma` 中新增 ProductBreakeven（C9）和 PlanProfitability（C10），然后执行 `prisma migrate dev --name profit_us2`
- [X] T050 [US2] 实现 `server/src/profit/repo/breakeven.repo.ts` 和 `server/src/profit/jobs/breakeven.ts`：按窗口 [1, 7, 14, 30] 天计算，统计期按北京时间截止到昨天、不含今天（contracts/profit-api.md）；窗口内没有数据时扩到 30 天，并记录 effectiveWindowDays；把 breakeven 接到 aggregate-daily 之后的链上（修改 `server/src/profit/jobs/events.ts`）
- [X] T051 [US2] 在 `server/src/profit/services/profit-query.service.ts` 中新增 breakeven 查询，返回格式与 contracts/profit-api.md 的 `GET /api/profit/breakeven` 一致
- [X] T052 [US2] 编写 `server/tests/integration/profit/us2-breakeven.test.ts`：灌入推广和订单数据后，PlanProfitability 的判定与单元测试的期望值一致

**Checkpoint**: US1 和 US2 都能独立验证

---

## Phase 5: User Story 3 - 结算后对账为实际利润 (Priority: P3)

**Goal**: 用账单实扣金额替换预估值，得到实际利润，并提供预估与实际的差异

**Independent Test**: 用已预估的订单加账单流水，检查实际利润、平台结算净额和差异报告

### 核心 — 测试先行

- [X] T053 [P] [US3] 编写 `server/tests/unit/profit/reconcile.test.ts`：
  - US3-1：状态变为 ACTUAL，平台费取账单实扣，platformSettlementNet 等于各流水金额之和（不变量 3）
  - 账单金额与订单金额不一致时以账单为准
  - US3-3：预估技术服务费 3.00、实扣 3.60 → 差异 0.60
  - 账单先于确认收货到达：通过 computeOrder 得到 ACTUAL，事件路径为 ESTIMATED → PENDING_SETTLEMENT → ACTUAL（不变量 7）
- [X] T054 [P] [US3] 编写 `server/tests/unit/adapters/pdd/bill-type-map.test.ts`：已知类型正确映射；未知 rawType 映射为 OTHER 并返回告警标记

### 核心 — 实现

- [X] T055 [US3] 复用 003 已实现的 `server/src/adapters/pdd/bill-type-map.ts`（003 先落地，见 003 plan「跨功能影响」）：补充 `(rawType) → FeeKind` 的映射，未知类型返回 `{feeKind: 'OTHER', unmapped: true}`，让 T054 通过；如 003 尚未实现，则按本条描述新建
- [X] T056 [US3] 实现 `server/src/profit/core/reconcile.ts` 的 `reconcileOrder()` 和 `server/src/profit/core/variance.ts` 的 `varianceByFeeKind()`，让 T053 通过；并在 `server/src/profit/core/compute-order.ts` 中接入 reconcileOrder 作为最后一步
- [X] T057 [US3] 在 `server/tests/golden/m0.test.ts` 中补充 SC-002 断言：平台结算净额与账单逐单一致，一致率 100%

### 接入

- [X] T058 [US3] 在 `server/prisma/schema.prisma` 中新增 UnmatchedBillFlow（C6），然后执行 `prisma migrate dev --name profit_us3`
- [X] T059 [US3] 实现 `server/src/profit/jobs/reconcile.ts`：按订单号匹配流水，找出受影响的订单 → 调用 computeOrder → 保存（状态迁移写 Event）；匹配不到订单的流水写入 UnmatchedBillFlow；遇到 unmapped 类型时输出告警日志。同时在 `server/src/profit/jobs/events.ts` 中订阅 BILL 类型的 ingest
- [X] T060 [US3] 在 `server/src/profit/jobs/aggregate-daily.ts` 中补充 SETTLEMENT_DATE 口径（按流水 occurredAt 归日），并把 UnmatchedBillFlow 计入店铺级行（FR-016）
- [X] T061 [P] [US3] 在 `server/src/profit/services/profit-query.service.ts` 中新增 variance 和 order events 查询，对应 `GET /api/profit/variance` 和 `GET /api/profit/orders/:orderId/events`；summary 支持 `dateBasis` 参数
- [X] T062 [US3] 编写 `server/tests/integration/profit/us3-reconcile.test.ts`：对账后状态为 ACTUAL；出现未匹配流水；两种日期口径的月合计差额等于跨月结算的金额

**Checkpoint**: US1–US3 都能独立验证

---

## Phase 6: User Story 4 - 退款冲回 (Priority: P4)

**Goal**: 按退款类型正确冲回利润，并保留冲回前的历史值

**Independent Test**: 用四种退款类型的订单检查冲回结果

### 核心 — 测试先行

- [X] T063 [P] [US4] 编写 `server/tests/unit/profit/refund.test.ts`：
  - US4-1 发货前退款：收入、成本、面单、包材全部冲回，推广费保留
  - US4-2 仅退款：只冲回收入
  - US4-3 退货退款且货已退回：成本按 returnRecoveryRatio 冲回（默认 1，测一个 0.8 的用例）
  - US4-4 部分退款 10 元：只冲回 10 元
  - US4-5：ACTUAL → REVERSED，冲回前的实际利润保留在 before 中
  - 订单有实际退款后移除 REFUND_LOSS_EST 项
  - 退款撤销（refundType 被清空）后，computeOrder 的结果与从未退款时完全一致
- [X] T064 [P] [US4] 编写 `server/tests/unit/adapters/pdd/refund-type-map.test.ts`：未知退款状态映射为 REFUND_ONLY，并带 `unrecognized: true`（research R10）

### 核心 — 实现

- [X] T065 [US4] 复用 003 已实现的 `server/src/adapters/pdd/refund-type-map.ts`（M0 校准），确认输出与 RefundType 枚举一致，让 T064 通过；如 003 尚未实现，则按 research R10 新建
- [X] T066 [US4] 实现 `server/src/profit/core/refund.ts` 的 `applyRefund()`：PARTIAL 不改变状态，其他类型通过 `transition()` 迁移到 REVERSED；并在 `server/src/profit/core/compute-order.ts` 中接入 applyRefund（位于加推广份额之后、对账之前），让 T063 通过

### 接入

- [X] T067 [US4] 实现 `server/src/profit/jobs/apply-refunds.ts`：从 ORDER 类型 ingest 中找出退款状态变化的订单（包括退款被撤销的订单），调用 computeOrder 后保存，遇到 unrecognized 状态时告警；并在 `server/src/profit/jobs/events.ts` 中把它接到 allocate-promo 之后
- [X] T068 [US4] 编写 `server/tests/integration/profit/us4-refund.test.ts`：已是 ACTUAL 的订单发生售后退款后状态为 REVERSED，事件历史可以查到

**Checkpoint**: US1–US4 都能独立验证

---

## Phase 7: User Story 5 - 口径修正后重算 (Priority: P5)

**Goal**: 成本或配置变更后只重算受影响的订单；支持全量重建，并在完成后原子切换

**Independent Test**: 修改一条成本，只有受影响订单的 calcVersion 变化；执行全量重建期间读接口返回旧结果

- [X] T069 [P] [US5] 编写 `server/tests/integration/profit/us5-recalc.test.ts`：
  - US5-1：补录缺失成本后，相关订单 costMissing 变为 false，其余订单的 calcVersion 不变
  - 修改某店铺的 FeeRule 覆盖值（effectiveFrom = D）后，只有该店铺 D 之后的订单被重算；修改某商品的 returnRecoveryRatio 后，只有该商品的退货退款订单被重算（FR-020）
  - US5-2：重建期间 summary 返回 `rebuilding: true` 且数值不变，重建完成后切换到新结果
- [X] T070 [P] [US5] 编写 `server/tests/integration/profit/perf-rebuild.test.ts`：3 万笔合成订单的 full-rebuild ≤ 10 分钟（SC-004）；用环境变量 `RUN_PERF=1` 开启
- [X] T071 [US5] 实现 `server/src/profit/jobs/cost-changed.ts`：根据 `cost.changed` 的 keys（`{keyType, keyValue, storeId?}`，分别按商家编码、SKU ID、商品 ID 查找，storeId 为空时查找该租户下的所有店铺）和 effectiveFrom 找出受影响的订单，入队 recalc-orders 时带上 orderIds；在 `server/src/profit/jobs/events.ts` 中订阅该事件
- [X] T072 [US5] 实现 `server/src/profit/jobs/full-rebuild.ts`：
  - 创建 ProfitRun（RUNNING），设置 `StoreProfitState.rebuildingRunId`，按批次写入新 run
  - 完成后在一个事务里切换 activeRunId，并把旧 run 标记为 SUPERSEDED
  - 失败时标记 FAILED，并清除 rebuildingRunId
  - 执行期间排队的增量任务在切换之后，基于新 run 执行
  - 如需按新的解析规则重算，由 003 重新解析原始文件后再发出 `rebuild.requested`
- [X] T073 [US5] 实现 `server/src/profit/services/rebuild.service.ts`：通过 `QuotaChecker` 接口校验配额（001 实现前先用返回「允许」的替身 `AllowAllQuotaChecker`；`NODE_ENV=production` 时检测到替身必须在启动时直接报错退出），超额抛 QUOTA_EXCEEDED（429），已有重建在跑时抛 REBUILD_IN_PROGRESS（409）；然后发出 `rebuild.requested`
- [X] T074 [P] [US5] 实现 `server/src/profit/jobs/cleanup-runs.ts`：异步删除 SUPERSEDED 状态的 run 数据

**Checkpoint**: 全部故事完成

---

## Phase 8: Polish & Cross-Cutting

- [X] T075 [P] 实现 `server/src/shared/alert.ts`：统一收集告警，包括未映射的账单类型、未识别的退款状态、ProfitInputError 和任务最终失败；MVP 先写结构化日志，企业微信推送留给 007
- [X] T076 [P] 在 `server/src/profit/README.md` 中写明模块边界、M0 校准点（`adapters/pdd/` 的三个文件）以及金样本目录的格式
- [X] T077 001 落地后，在 `server/src/profit/services/rebuild.service.ts` 中把 `AllowAllQuotaChecker` 替换为 001 的配额服务，并补充超额返回 429 的集成测试 `server/tests/integration/profit/quota.test.ts`（上线前必须完成）。2026-09-27：`createProfitDeps` 使用 003 依赖中的 `DbQuotaChecker`，测试按真实套餐额度验证 429
- [X] T078 001 落地后，在 `server/prisma/schema.prisma` 中为 005 各表的 tenantId、storeId 补上指向 Tenant、Store 的外键，执行 `prisma migrate dev --name profit_fk`
  - 2026-09-28 决定不做（用户确认）：全系统统一靠 tenantId + Prisma 租户守卫隔离，001–007 没有任何业务表对 Tenant、Store 建外键，只给 005 加会不一致；租户和店铺只标记删除（purgedAt）、不删行，外键防不住实际的风险；加外键还要重写全部利润测试夹具，并给批量重算增加写入开销。以后如要统一加外键，作为独立任务覆盖 003–007 全部业务表
- [X] T079 按 `specs/005-profit-engine/quickstart.md` 的第 1–3 节逐项验证，把结果记录到本文件末尾
- [X] T080 运行 `/code-review high`；因为涉及租户数据，再运行 `/security-review`，修复发现的问题
  - 结果（2026-09-27）：`/code-review high`（ded7bbb..8171ce8）10 条问题已修复（bf359cb、3e335b4）；安全审查（ded7bbb..3e335b4，按模块 5 路并行）发现 2 条——登录后 `next` 开放重定向、订单追溯不受可查看范围限制——已修复并补测试。低于门槛未修：未登录可判断手机号是否已注册（otp/verify 的 TERMS_REQUIRED 与 OTP_INVALID 区别）——2026-09-28 已修：otp/verify、wechat/bind-phone、更换手机号都改为先校验验证码再返回与账号状态有关的结果，并补账号枚举测试
- [X] T081 实现过程中如有口径或决定变化，同步更新 `specs/005-profit-engine/data-model.md`、`research.md` 和 `docs/PRD.md`「利润口径与成本模型」一节
  - 2026-09-28：PRD（本地与线上）「利润口径与成本模型」补「利润汇总规则」：综合利润、推广费分摊、退款冲回、预估售后损耗与退款率窗口、缺成本订单与利润率分母；data-model 已在 H 节记录

---

## Phase 9: 来自 001 的配套任务

- [X] T082 实现 `server/src/profit/jobs/purge-handler.ts`：通过 `shared/events.ts` 在队列 `profit-events` 上订阅 `store.purge` 和 `tenant.purge`，删除该店铺（或该租户）的 OrderProfit、OrderProfitComponent、OrderProfitEvent、ProfitDaily、ProductBreakeven、PlanProfitability、UnmatchedBillFlow、UnallocatedPromo、ProfitRun、StoreProfitState；`tenant.purge` 时再删除 FeeRule。删除必须幂等，完成后调用 `purgeAck(tenantId, storeId, 'profit')`；同时编写 `server/tests/integration/profit/purge-handler.test.ts`
- [X] T083 在 `server/src/profit/services/profit-query.service.ts` 的所有查询中，按 001 的 `visibleFrom(scope)` 截取日期范围：`from = max(from, visibleFrom)`，并在响应中返回 `visibleFrom`，供看板提示「升级后可以查看更早的数据」（001 FR-023）；同时补充测试：FREE 套餐的租户查询 8 天前的数据时，结果被截取

---

## Phase 10: 来自 006 的配套任务

- [X] T084 ProfitDaily 增加综合利润（006 research R5、本功能 data-model C8、FR-019）：在 `server/prisma/schema.prisma` 的 ProfitDaily 上新增 `combinedProfit`（Money）、`settledOrderCount`（int）、`settledIncome`（Money）、`promoPendingCount`（int，`promoPending = true` 的订单数），并新增索引 `(tenantId, runId, dateBasis, bizDate)` 和 `(tenantId, runId, dateBasis, productId, bizDate)`，执行 `prisma migrate dev --name profit_daily_combined`；在 `server/src/profit/jobs/aggregate-daily.ts` 的 ORDER_DATE（T039）和 SETTLEMENT_DATE（T060）两种口径中写入：combinedProfit = Σ（订单 actualProfit 有值 ? actualProfit : estimatedProfit），不含 costMissing 订单；settledOrderCount / settledIncome 为 actualProfit 有值的订单数和成交额；`byFeeKind[k].combined` 对已对账订单取 basis = ACTUAL 的行、其余取 ESTIMATED 的行。在 `server/tests/integration/profit/us1-estimate.test.ts` 和 `us3-reconcile.test.ts` 中补充断言：部分订单已对账时 combinedProfit 等于逐单合成的结果
- [X] T085 PlanProfitability 增加 `productDetail`（本功能 data-model C10、006 FR-011；**`planVerdict()` 返回 productDetail 的部分已随 T048 实现并测试，剩余数据库列与写入**）：`server/src/profit/core/plan-verdict.ts` 的 `planVerdict()` 同时返回所推各商品的 `{productId, spend, gmv, gmvShare, breakevenRoi?, flag}`，gmvShare 之和必须严格等于 1（用 T006 的 `largestRemainder`，unit 取 `'0.00000001'`，与比率列 `Decimal(12,8)` 一致）；在 schema 中新增 JSON 列并执行 `prisma migrate dev --name plan_product_detail`；`server/src/profit/jobs/breakeven.ts`（T050）写入该列；在 `server/tests/unit/profit/plan-verdict.test.ts` 中补充多商品计划的用例
- [X] T086 `server/src/profit/services/profit-query.service.ts` 的所有查询函数增加可选参数 `runs?: RunSnapshot`（006 research R4）：传入时按快照中的 activeRunId 过滤，不再各自读取 StoreProfitState；summary 返回 combinedProfit、orderCount、settledOrderCount、settledIncome、promoPendingOrderCount（ProfitDaily.promoPendingCount 之和）和 `byFeeKind[k].combined`；breakeven 的 plans 每行增加 storeId 和 productDetail，并校验 window 不超过套餐可查看天数（T083 之后生效）。补充测试：传入快照后，即使在两次查询之间切换 activeRunId，返回结果仍来自快照中的 run
- [X] T087 扩充 `server/src/profit/services/profit-query.service.ts`（006 contracts/dashboard-api.md 第 2 节、data-model B3）：`products` 按 (storeId, productId) 分行，增加 `q`（匹配商品名称、商品 ID、商家编码）、`costMissingOnly`，返回 productName、orderCount、combinedProfit、costMissing，`sort` 增加 combinedProfit；新增 `productSkus(scope, storeId, productId, from, to, dateBasis, runs?)` 按 SKU 汇总；`orders` 增加 productId、skuId 过滤；新增 `storesOverview(scope, storeIds, from, to, dateBasis, window, runs?)` 每店一行，含 lossPlanCount（verdict ∈ {LOSS, SPEND_NO_SALES}）；同时编写 `server/tests/integration/profit/query-006.test.ts`

---

## Phase 11: 来自 007 的配套任务

- [X] T088 扩展 `server/src/shared/alert.ts`（T075），供 007 挂载运营群出口（007 research R12）：定义告警载荷类型 `OpsAlert = {code, reportKind?, fields?, storeCount, count, firstAt, lastAt}`（不允许携带金额等经营数据字段）；新增 `registerAlertSink(sink: {name, send(alert: OpsAlert): Promise<void>})`；合并窗口（003 research R12，30 分钟）中首次发生时立即调用各 sink，窗口结束时如次数有增加再调用一次；sink 抛错只写日志，不影响业务流程；同时编写 `server/tests/unit/shared/alert-sink.test.ts`

---

## Dependencies & Execution Order

### Phase Dependencies

```text
Phase 1 ──▶ Phase 2A ──▶ 各故事「核心」段（US1–US5 核心可并行）
               │
001/003/004 ──▶ Phase 2B ──▶ 各故事「接入」段（按 US1 → US2 → US3 → US4 → US5 顺序）
                                        └──▶ Phase 8
```

### User Story Dependencies

- **US1**：只依赖 Phase 2A 和 2B，是 MVP
- **US2**：核心段独立；接入段用到 US1 的 ProfitDaily 和订单利润数据（T035、T039）
- **US3**：核心段独立；接入段修改 US1 的 aggregate-daily（T060 依赖 T039）
- **US4**：核心段依赖 T011（状态机）；接入段接在 US1 的事件链上
- **US5**：依赖 US1 的 recalc-orders（T037）；全量重建会复用 US1–US4 的所有任务

### Within Each Story

测试 → 核心实现 → schema 与迁移 → repo → jobs → services → 集成测试

---

## Parallel Examples

```text
# Phase 2A 完成后，五个故事的核心测试可以同时写：
T022 T023 T024 T025 T026 (US1) | T045 T046 (US2) | T053 T054 (US3) | T063 T064 (US4)

# US1 核心实现中可以并行的任务：
T027 fee-defaults | T028 match-cost | T029 fee-rules | T030 refund-rate | T032 allocate-promo
# 然后是 T031 estimate（依赖 T028–T030）

# US1 接入段中可以并行的任务：
T036 repo | T041 query service | T042 config service
```

---

## Implementation Strategy

### 现在（M0 期间）

什么都不执行。M0 拿到样本后，先把期望值整理成 `m0-validation/samples/<seller>/expected.json`（不进 git），供 T034 使用。

### M0 通过后：先做核心，不等上游

1. Phase 1 → Phase 2A
2. 按 US1 → US2 → US3 → US4 的顺序完成核心段
3. 跑 T034 金样本测试，**用真实账单校准 `adapters/pdd/` 下的三个文件**
4. 这时利润口径已经可以离线验证，不需要插件和数据库

### 上游落地后：接入

1. 001/003/004 的表落地 → Phase 2B
2. 完成 US1 接入 → **停下来验证**（MVP）
3. 依次完成 US2、US3、US4、US5 的接入 → Phase 8

---

## Notes

- 共 88 个任务（T082–T083 是为 001 新增的配套任务，T084–T087 是为 006 新增的配套任务，T088 是为 007 新增的配套任务）。[P] 表示改的是不同文件且没有未完成的依赖
- 每完成一个任务或一组逻辑任务就提交一次
- 所有 schema 变更都用 `prisma migrate dev`
- 禁止出现 `any`，禁止用 float 表示金额

---

## T079 quickstart 验证记录（2026-09-27，M0 前：费率、账单类型映射是占位值，001 未落地，身份与配额为替身）

| 节 | 命令 | 结果 |
|---|---|---|
| 1 核心单元测试 | `pnpm --filter server test profit` | 12 个文件 105 个测试通过 |
| 2 M0 金样本 | `pnpm --filter server test:golden` | SKIPPED：没有 M0 样本 |
| 3 集成 1–5 | `pnpm --filter server test:integration profit` | 3 个文件 13 个测试通过：us1-estimate（场景 1、5；本机从事件到 ProfitDaily 写入约 0.2 秒）、us5-recalc（2、3 的重建切换、4）、us2-us4（保本 ROI、对账、冲回） |
| 3 性能 | `RUN_PERF=1 … profit/perf-rebuild.test.ts` | 3 万笔订单全量重建 50 秒（≤ 10 分钟） |
| 4 手工验收 | — | 等 M2 看板上线 |

实现中确定的口径与契约调整见 data-model.md 第 H 节、contracts/jobs.md「实现说明」。T081 其余部分（docs/PRD.md「利润口径与成本模型」一节）待与用户确认后再同步。

