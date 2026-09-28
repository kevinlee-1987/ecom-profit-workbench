---
description: "Task list for 006-profit-dashboard"
---

# Tasks: 利润看板（保本 ROI / 利润总览 / SKU 排行 / 多店汇总 / 商品漏斗）

**Input**: Design documents from `/specs/006-profit-dashboard/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 II 要求每个数据接口都有跨租户负向测试；SC-002 要求看板数字与 005/003 的来源结果一致。
每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：本功能不依赖 M0 实测结论，M0 前可以执行；页面先做简单可用的版本，界面细节后续迭代（原型见 https://claude.ai/artifact/5X5pnBqvukiJd3hSQrM87z）。实现顺序排在 001 之后。

**上游前置任务**（Phase 2B 开始前必须完成）：
- 003：T002（web 骨架）、T008（`assertNoStubsInProduction` 与替身登记）、T022（`SessionResolver` 替身）、T027（SyncStatus 读取）、T065（PromoRealtimeSnapshot 表）
- 004：T003（Tailwind 与 `(app)` 外壳）、T005（`PermissionChecker` 替身）、T039（`SellerFeeBanner`）、**T049（`getSellerFeeStatus`，为 006 新增）**
- 005：T006（decimal 与 `fmtMoney`/`fmtRoi`/`fmtPct`）、T013（TenantScope 与 Prisma 守卫）、T041、T051（查询服务）、
  **T084–T087（为 006 新增的配套任务：综合利润、计划商品明细、RunSnapshot、查询扩充）**
- 001：M2 内测前的最小集合（登录、租户、店铺）；US6 未实现时，套餐可查看范围用本功能的替身（T013），由 T066 替换

**Organization**: Phase 2A 是纯函数，不依赖上游，可以最先完成；Phase 2B 起需要上游表和服务落地。
每个故事按「测试 → 查询服务 → Route Handler → 页面 → 接口测试」推进。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: 所属用户故事（US1–US6）
- 路径都相对仓库根目录；`server/` 和 `web/` 是 pnpm workspace 中的包（005 research R1）

---

## Phase 1: Setup

**Purpose**: 给 web 包补上看板需要的依赖和测试工具

- [X] T001 在 `web/package.json` 中加入 `recharts`（dependencies）以及 `vitest`、`@playwright/test`（devDependencies，已有则跳过），版本先用 Context7 核对当时最新的稳定版再锁定（research R12）；增加脚本 `test`（vitest）和 `e2e`（playwright）
  - 2026-09-27：已加入 recharts 3.10.1（及 react-is）；vitest 早已配置；@playwright/test 1.63.0 与脚本 `e2e` 随 T060 加入
- [X] T002 [P] 创建 `web/vitest.config.ts`（project `api`：`tests/api/**`，使用 `DATABASE_URL_TEST`、`REDIS_URL_TEST`，与 `server/docker-compose.test.yml` 一致）和 `web/playwright.config.ts`（两个 project：桌面 Chrome 1440×900、手机视口 390×844；webServer 以测试环境启动 `next dev`，启动前运行 T012 的 seed）
- [X] T003 [P] 在 `web/eslint.config.js` 中对 `web/app/(app)/dashboard/**` 和 `web/components/dashboard/**` 开启 `@typescript-eslint/no-explicit-any: error`，并用 `no-restricted-syntax` 禁止 `parseFloat(...)` 和 `Number(...)`，唯一例外是 `web/components/dashboard/TrendChart.tsx`（图表只在计算像素位置时转 Number，research R12）

---

## Phase 2A: Foundational — 纯函数（不依赖上游）

**Purpose**: 筛选条件、比率、提示判定和展示文案，全部可以离线测试

- [X] T004 [P] 在 `server/src/dashboard/types.ts` 中定义 data-model C1–C8 的类型：`DashboardScope`、`DashboardFilter`、`RunSnapshot`（`{[storeId]: {activeRunId: string | null, rebuilding: boolean}}`）、`AlertSet`、`BreakevenView`、`OverviewView`、`ProductRankView`、`StoresOverviewView`、`FunnelView`；所有金额和比率字段的类型都是 `DecimalString`（品牌类型的 string），禁止 number
- [X] T005 [P] 编写 `server/tests/unit/dashboard/filter.test.ts`，覆盖 data-model C2 和 D：
  - 预设 `today` `yesterday` `last7` `last30` `thisMonth` `lastMonth` 按北京时间（UTC+8）推出 from/to，在 UTC 16:00 前后各测一次
  - `granularity=week` 时周从周一开始
  - `from < visibleFrom` 时截取到 visibleFrom 并返回 `clampedFrom = true`；`visibleFrom = null` 时不截取
  - 「`window` 必须 ≤ visibleDays（不限时任意）」：免费版（7 天）传 14 → 回退默认值 7，并返回校验错误供 Route Handler 输出 `400 VALIDATION`
  - 「`from ≤ to`；自定义范围最长 366 天」；「`sort` 只接受各视图白名单中的字段；`pageSize ≤ 200`」
  - `stores=all` 与显式 id 列表的解析；缺少参数时用传入的偏好（Cookie）补全
- [X] T006 实现 `server/src/dashboard/filter.ts` 的 `parseFilter(searchParams, {view, visibleFrom, visibleDays, prefs, now})`，返回 `{filter, clampedFrom, errors}`，让 T005 通过（依赖 T004）
- [X] T007 [P] 编写 `server/tests/unit/dashboard/ratios.test.ts`：`ratio(num, den)` 在 den = 0 时返回 null；利润率 = combinedProfit ÷ income；多店合计后重新相除，不对各店比率求平均（例：A 店 100/1000、B 店 0/10 → 合计 100/1010，而不是 5%）；下单转化率、支付转化率、退款率的分子分母与 research R10 一致；全部用 Decimal，结果为 `DecimalString`
- [X] T008 实现 `server/src/dashboard/ratios.ts`，让 T007 通过（依赖 T004）
- [X] T009 [P] 编写 `server/tests/unit/dashboard/alerts.test.ts`，逐条覆盖 research R6 的判定表：
  - ORDER / BILL / PROMO / PRODUCT 任一类 `lastSuccessAt` 早于 24 小时前 → 同步超时，带 kind、lastSuccessAt、lastFailure；恰好 24 小时不算超时
  - 从未成功时以 `Store.boundAt` 起算；绑定不满 24 小时且没有任何一类成功过 → `firstSyncPending`，不报同步超时
  - `syncEnabled = false` → `syncPaused`，且不再报同步超时
  - `configured = false` → `sellerFeeMissing`
  - costCoverage 为 `"0.9499"` → belowThreshold；`"0.95"` → 不低于（Decimal 比较，不转 number）
  - RunSnapshot 中 `rebuilding = true` → 只对该店报重算中
  - `dataUpdatedAt` = 所选店铺 ORDER 类 `lastSuccessAt` 中最早的一个；有店铺从未成功时为 null
- [X] T010 实现 `server/src/dashboard/alerts.ts` 的纯函数 `evaluateAlerts(input, now)`：输入为各来源的原始值，输出 data-model C3 的 AlertSet，让 T009 通过（依赖 T004）
- [X] T011 [P] 实现 `web/lib/dashboard/labels.ts`：005 的 Verdict（`PROFIT` 盈利｜`NEAR_BREAKEVEN` 接近保本｜`LOSS` 亏钱｜`NO_SPEND` 无花费｜`SPEND_NO_SALES` 有花费无成交（全亏）｜`UNKNOWN` 无法判断（成本缺失））、商品 flag（`LOSS_WITHOUT_PROMO` 不推广也亏损｜`INSUFFICIENT_DATA` 数据不足｜`OK`）、Source（`ORDER` 订单报表｜`COST_TABLE` 成本表｜`FEE_RULE` 费率规则｜`SELLER_CONFIG` 卖家费用设置｜`PROMO_REPORT` 推广报表｜`HISTORICAL_RATE` 历史退款率估算｜`BILL` 平台账单｜`REFUND` 退款冲回）、FeeKind、ProfitStatus、003 的报表 kind（订单 / 资金 / 推广 / 商品）的中文文案；每张表都用 `satisfies Record<枚举, string>` 保证不漏值（contracts/pages.md 第 5、7 节）
- [X] T012 [P] 实现 `server/tests/fixtures/dashboard/builders.ts`（ProfitDaily、PlanProfitability、ProductBreakeven、OrderProfit、SyncStatus、ProductDaily、PromoRealtimeSnapshot 的构造器，金额一律用字符串）和 `server/tests/fixtures/dashboard/seed.ts`，按 quickstart.md「前置条件」生成：租户 A 3 家店 × 90 天 × 约 200 个商品，六种计划标记各至少一例；店铺 1 面单包材未设置、成本覆盖率 90%、订单报表最后成功在 25 小时前；店铺 3 `syncEnabled = false`；租户 B 1 家店、免费版
  - 2026-09-27：seed.ts 随 T060 实现，规模按 e2e 用例需要精简（租户 A 3 店 × 30 天、租户 B 免费版、租户 C 20 店），日期相对今天；大数据量性能见 `tests/integration/dashboard/perf.test.ts`。e2e 环境：独立库 pdd_e2e、Redis 2 号库，见 `web/tests/e2e/README.md`

---

## Phase 2B: Foundational — 鉴权、快照与页面框架（依赖上游前置任务）

**Purpose**: 所有故事共用的鉴权入口、RunSnapshot、Route Handler 与页面框架、导出基础

**⚠️ CRITICAL**: 本阶段完成前，不能开始任何用户故事

- [X] T013 [P] 实现 `server/src/dashboard/stubs/visible-range.ts`：接口 `VisibleRangeProvider { visibleFrom(scope): Date | null; visibleDays(scope): number | null }` 和替身 `NullVisibleRangeProvider`（两者都返回 null，即不限），把替身登记到 003 T008 的 `assertNoStubsInProduction()` 中（research R7；001 contracts/stub-replacements.md 中的 `VisibleRangeProvider` 一行）
- [X] T014 [P] 实现 `server/src/dashboard/repo/stores.repo.ts`：`listDashboardStores(scope)` 只返回本租户 `status = ACTIVE` 的店铺 `{id, name, status, syncEnabled, boundAt}`（UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 和已永久删除的都不返回）；`findOwnedStoreIds(scope, ids)` 返回其中属于本租户且 ACTIVE 的 id；函数第一个参数都是 TenantScope
- [X] T015 [P] 实现 `server/src/dashboard/run-snapshot.ts` 的 `loadRunSnapshot(scope, storeIds)`：一次查询读取所选店铺的 StoreProfitState，返回 RunSnapshot；没有 StoreProfitState 的店铺 `activeRunId = null`（页面按「首次同步中」处理）（research R4）
- [X] T016 实现 `server/src/dashboard/access.ts` 的 `requireDashboardScope({cookies, requestedStoreIds})`（依赖 T013、T014），按 research R3：
  1. 用 `SessionResolver` 解析 `sid`；只有运营方 Cookie `op_sid` 或未登录 → `DashboardHttpError(401, 'UNAUTHENTICATED')`
  2. `PermissionChecker.can(scope, userId, 'dashboard.read')` 不通过 → 403
  3. `requestedStoreIds` 为 `all` 时取全部店铺；否则任何一个 id 不在 `findOwnedStoreIds` 结果中 → `404 NOT_FOUND`，message 固定为「店铺不存在或无权查看」，与 id 根本不存在时完全相同
  4. 返回 `DashboardScope`，其中 `visibleFrom` 来自 VisibleRangeProvider，`canWrite = {cost: can('cost.write'), sellerFee: can('sellerFee.write')}`
- [X] T017 编写 `server/tests/integration/dashboard/access.test.ts`：其他租户的 storeId → 404，且错误对象与不存在的 id 逐字段相等；列表中混入一个其他租户的 storeId → 404；只有 `op_sid` → 401；没有 Cookie → 401；VIEWER 通过且 `canWrite` 两项都为 false；本租户已永久删除、UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 的店铺 → 404，且 `stores=all` 时不包含它们
- [X] T018 实现 `web/lib/dashboard/route.ts` 的 `dashboardRoute({schema, handler})`（依赖 T006、T015、T016）：解析会话和筛选参数 → 加载 RunSnapshot → 调用 handler；响应统一带 `rebuildingStoreIds`、`visibleFrom`、`clampedFrom`；Decimal 一律序列化为字符串，序列化时发现金额字段是 JS number 就抛错；`DashboardHttpError` 和校验错误按 005 的错误格式 `{error:{code,message}}` 输出；只导出 `GET`（contracts/dashboard-api.md 第 1 节）
- [X] T019 实现 `web/lib/dashboard/prefs.ts` 和 `web/lib/dashboard/page-context.ts`（依赖 T006、T016），并编写 `web/tests/api/prefs.test.ts`：
  - Cookie `dash_pref`：按 tenantId 分键的 JSON，`SameSite=Lax`、`Path=/dashboard`、有效期 1 年；只保存 stores、preset、granularity、basis、window；读取时过滤掉不属于当前租户的 storeId；解析失败时当作没有偏好（research R8）
  - `getDashboardContext(searchParams)`：供 Server Component 使用；401 → `redirect('/login?next=...')`；404 → 返回 `{notFound: true}` 由页面渲染 NotFoundState；URL 没带筛选参数时用 Cookie 补全
- [X] T020 实现 `server/src/dashboard/services/export.ts` 和 `web/app/api/dashboard/export/route.ts`（依赖 T018），并编写 `server/tests/unit/dashboard/export.test.ts`：
  - `buildWorkbook(viewSpec, rows)` 使用 004 选定的 xlsx 库；单元格写入按展示规则取整后的数值：金额 2 位、ROI 2 位、比率写成百分数 1 位（research R11）
  - 超过 20,000 行抛 `ExportTooLargeError`，路由返回 `413 EXPORT_TOO_LARGE`
  - 文件名 `{看板名}_{店铺名或"全部店铺"}_{from}_{to}.xlsx`，用 `filename*=UTF-8''` 编码
  - 路由按 `view` 参数查注册表，未注册的 view 返回 `400 VALIDATION`；各故事在自己的阶段注册 view（T027、T033、T045）
- [X] T021 实现看板框架（依赖 T011、T019），页面结构按 contracts/pages.md 第 1、2、4 节：
  - `web/app/(app)/dashboard/layout.tsx`：筛选栏 + 提示区插槽（US3 填入）+ 正文 + 页脚插槽；导航包含六个看板，租户只有 1 家店时隐藏「多店汇总」
  - `web/app/(app)/dashboard/page.tsx`：重定向到 `/dashboard/breakeven`，带上 Cookie 中的筛选条件
  - `web/components/dashboard/FilterBar.tsx`（Client）：店铺全部 / 多选 / 单店、日期预设与自定义；各页面声明是否显示粒度、日期口径、统计期；修改后更新 URL 并写 Cookie
  - 共用组件 `LossBadge`（红色 + 「亏损」文字，FR-006）、`SignedMoney`、`Money`、`Roi`、`Pct`（内部调用 005 的 `fmtMoney`、`fmtRoi`、`fmtPct`）、`EmptyState`、`NotFoundState`（「店铺不存在或无权查看」+ 返回全部店铺的链接）、`ErrorState`（「加载失败，请刷新重试」+ 错误编号），放在 `web/components/dashboard/`

**Checkpoint**: 鉴权、筛选、快照、导出基础和页面框架就绪，各故事可以开始

---

## Phase 3: User Story 1 - 保本 ROI 看板 (Priority: P1) 🎯 MVP

**Goal**: 卖家打开首页就能看到亏钱计划、估算亏损和建议目标 ROI

**Independent Test**: 用 T012 的数据打开 `/dashboard/breakeven`，六种计划的标记、数值、建议文字、排序都正确；页面没有任何写平台后台的按钮

- [X] T022 [P] [US1] 编写 `server/tests/integration/dashboard/us1-breakeven.test.ts`：
  - US1 场景 1：花费 1,000、成交 3,000、保本 4.00 的计划出现在 lossPlans 中，actualRoi、breakevenRoi、estimatedLoss `"250.0000"`、lossPer100 `"25.0000"`、suggestedMinRoi `"4.00"` 与 005 的 PlanProfitability 逐字段相等（SC-002）
  - 场景 2：lossPlans 默认按 estimatedLoss 降序，`sort=lossPer100` 时按每 100 元亏损降序
  - 场景 3、4：`lossWithoutPromo = true` 的计划没有 breakevenRoi 和 suggestedMinRoi；SPEND_NO_SALES 进入 lossPlans，NO_SPEND 不进入
  - 场景 5：window 从 7 改为 30，返回 30 天的结果
  - 场景 6：今天有 PromoRealtimeSnapshot 的计划附带 `realtime`，昨天的快照不附带；有无 realtime 时 verdict 和所有合计都相同
  - 场景 7：effectiveWindowDays = 30 的商品原样返回
  - 多商品计划的 productDetail 中 gmvShare 之和为 1
- [X] T023 [P] [US1] 实现 `server/src/dashboard/repo/promo-realtime.repo.ts` 的 `todayRealtime(scope, storeIds, now)`：只取北京时间今天的 PromoRealtimeSnapshot，返回 `{storeId, planId, spend, gmv, capturedAt}`
- [X] T024 [US1] 实现 `server/src/dashboard/services/breakeven-view.ts` 的 `getBreakevenView(scope, filter, runs)`（依赖 T023 和 005 T086）：调用 005 breakeven 查询（传入 runs）；`lossPlans` = verdict ∈ {`LOSS`, `SPEND_NO_SALES`}，按 filter.sort 排序；按 (storeId, planId) 附加 realtime，只附加、不改任何值；商品列表带 productName；让 T022 通过
- [X] T025 [US1] 实现 Route Handler `web/app/api/profit/breakeven/route.ts`（contracts/dashboard-api.md 第 2 节：plans 带 storeId 和 productDetail；window 超出套餐可查看天数时 `400 VALIDATION`）和 `web/app/api/dashboard/breakeven-realtime/route.ts`（第 3 节），都通过 T018 的 `dashboardRoute`
- [X] T026 [US1] 实现页面 `web/app/(app)/dashboard/breakeven/page.tsx` 及组件 `web/components/dashboard/breakeven/{LossPlanCard,PlanTable,ProductBreakevenTable,WindowSwitch}.tsx`，按 contracts/pages.md 第 5 节：
  - 亏钱计划卡片：实际 ROI vs 保本 ROI、估算亏损、每 100 元亏损、「建议将目标 ROI 调至不低于 {x}」；lossWithoutPromo 显示「不推广也亏损，请先检查成本和售价」；SPEND_NO_SALES 显示「有花费无成交（全亏）」
  - 卡片右下角「今日实时：花费 {x}，成交 {y}（{时间}，不计入利润）」
  - 计划行可展开 productDetail；样本不足的商品显示「按近 {n} 天计算」
  - WindowSwitch：超过 visibleDays 的选项置灰，悬停说明「当前套餐可查看最近 {n} 天」
  - 页面上没有任何修改出价、暂停计划的按钮或链接（FR-005）
- [X] T027 [US1] 在 T020 的注册表中注册导出 view `loss-plans`，列按 contracts/dashboard-api.md 第 3 节；在亏钱计划卡片区加导出按钮 `web/components/dashboard/ExportButton.tsx`（带上当前筛选参数）
- [X] T028 [P] [US1] 编写 `web/tests/api/breakeven.test.ts`：两个接口的正常响应格式（金额为字符串）；contracts/dashboard-api.md 第 4 节的负向清单全部用例；`/api/dashboard/export?view=loss-plans` 的内容与页面数据一致

**Checkpoint**: US1 可以单独演示——这就是 MVP

---

## Phase 4: User Story 2 - 利润总览 (Priority: P2)

**Goal**: 按日 / 周 / 月看销售额、费用和综合利润，预估与实际可展开，能看差异并导出

**Independent Test**: 用 T012 的数据分别按日、周、月查看，合计与 005 的 summary 逐项一致；切换结算日口径后数值变化；导出内容与页面一致

- [X] T029 [P] [US2] 编写 `server/tests/integration/dashboard/us2-overview.test.ts`：
  - 场景 1：近 30 天按日的 series 与 ProfitDaily 按日求和一致；byFeeKind 每项的 estimated、actual、combined 与 005 一致（SC-002）
  - 场景 2：按周（周一开始、北京时间）、按月汇总，三种粒度的合计完全相等
  - 场景 3：combinedProfit 是主数字；`settledIncomeRatio` = settledIncome ÷ income
  - 场景 4：「预估—实际差异」按差额从大到小排列，每条的预估值、实际值、差额与 005 variance 查询的结果一致
  - 边界情况「部分报表缺失」：有 3 笔 `promoPending = true` 的订单时 `promoPendingOrderCount = 3`
  - 场景 5：`basis=SETTLEMENT_DATE` 读取结算日口径的行
  - 场景 6：未匹配账单流水和未分摊推广费作为店铺层面的单独一行计入合计
  - 场景 7：overview 导出的「明细」和「合计」两个工作表与视图数据按展示规则取整后一致
- [X] T030 [US2] 实现 `server/src/dashboard/services/overview-view.ts` 的 `getOverviewView(scope, filter, runs)`（依赖 005 T084、T086）：调用 005 summary（带 runs、granularity、dateBasis），返回 data-model C5（含 promoPendingOrderCount）；店铺层面一行附带未匹配流水和未分摊推广费的明细入口；让 T029 通过
- [X] T031 [US2] 实现 Route Handler `web/app/api/profit/summary/route.ts`（按 contracts/dashboard-api.md 第 2 节扩充字段）和 `web/app/api/profit/variance/route.ts`（按 005 原样），都通过 `dashboardRoute`
- [X] T032 [US2] 实现页面 `web/app/(app)/dashboard/overview/page.tsx` 及组件 `web/components/dashboard/overview/{KpiCards,FeeBreakdownTable,VarianceDrawer,BasisSwitch,GranularitySwitch}.tsx` 和 `web/components/dashboard/TrendChart.tsx`（Client，Recharts），按 contracts/pages.md 第 6 节：
  - 指标卡的主数字是综合利润，旁边说明「已结算订单用实际利润，未结算订单用预估利润」；「展开预估 / 实际」后显示两列；显示已结算占比；`promoPendingOrderCount > 0` 时在指标卡下方提示「{n} 笔订单的推广费待更新，利润暂按不含推广费计算」
  - 趋势图：柱状为销售额、折线为综合利润，可切换显示预估、实际两条线；只在计算坐标时转 Number，坐标轴刻度和提示框用格式化函数（research R12）
  - 费用拆解表最后一行为店铺层面，可展开明细；标题旁显示当前日期口径
- [X] T033 [US2] 在 T020 的注册表中注册导出 view `overview`（「明细」「合计」两个工作表，列按 contracts/dashboard-api.md 第 3 节），并在页面放置 ExportButton
- [X] T034 [P] [US2] 编写 `web/tests/api/overview.test.ts`：summary、variance、`export?view=overview` 的正常响应和负向清单全部用例

**Checkpoint**: US1、US2 都能单独工作

---

## Phase 5: User Story 3 - 数据可信度提示 (Priority: P3)

**Goal**: 每个看板都能看到同步超时、面单包材未设置、成本覆盖率不足、重算中等提示，并能进入处理入口

**Independent Test**: 分别构造四种状态，对应提示出现、文案正确、入口按权限显示；状态恢复后提示消失

- [X] T035 [P] [US3] 编写 `server/tests/integration/dashboard/us3-alerts.test.ts`：
  - 场景 1–3：店铺 1 同时出现同步超时（kind = ORDER，带 lastSuccessAt 和 lastFailure）、面单包材未设置、成本覆盖率 90% 三条，缺失商品清单按成交额降序、最多 20 条
  - 场景 4：对店铺 2 设置 rebuildingRunId → 只有店铺 2 报重算中；**在同一次请求的两次查询之间切换 activeRunId**（测试中通过钩子模拟），返回的所有数字仍来自切换前的 run（research R4、FR-020）
  - 场景 5：VIEWER 的 AlertSet 中 `canWrite` 为 false
  - 场景 6：所有报表都在 24 小时内成功时没有同步提示，dataUpdatedAt 有值
  - 店铺 3（`syncEnabled = false`）只报已暂停，不报同步超时；刚绑定 2 小时、没有任何成功记录的店铺报首次同步中
- [X] T036 [US3] 实现 `server/src/dashboard/repo/sync.repo.ts`（读取所选店铺的 SyncStatus）和 `server/src/dashboard/services/alerts.service.ts` 的 `collectAlerts(scope, filter, runs)`（依赖 T010、004 T049）：汇总 SyncStatus、Store、004 `getSellerFeeStatus`、005 summary 的 costCoverage 和 missingCostProducts、RunSnapshot，交给 `evaluateAlerts`；让 T035 通过
- [X] T037 [US3] 实现 Route Handler `web/app/api/dashboard/alerts/route.ts`（contracts/dashboard-api.md 第 3 节），通过 `dashboardRoute`
- [X] T038 [US3] 实现 `web/components/dashboard/AlertStack.tsx` 并放入 T021 布局的提示区插槽，在页脚显示「数据更新于 {时间}」：
  - 顺序和文案按 contracts/pages.md 第 3 节：重算中 → 同步超时 → 已暂停同步 → 首次同步中 → 面单包材未设置 → 成本覆盖率不足 → 范围被截取
  - 同类提示按店铺合并成一条，可展开查看各店详情；「面单、包材未设置」复用 004 的 `SellerFeeBanner`
  - 入口按 `canWrite` 显示：有权限显示「去设置」「去补录成本」，没有权限显示「请联系管理员设置 / 补录」（FR-022）；「已暂停同步」的套餐页入口只对 OWNER 显示
- [X] T039 [US3] 在各看板页面中接入 contracts/pages.md 第 4 节的状态：新店还没有任何数据 → 「首次同步进行中」引导卡片（不画全 0 图表）；成本表为空（判断条件：所选店铺有订单，且所选范围 costCoverage = 0）→ 利润列显示「待补录成本」并突出导入成本入口（按权限）；所选范围没有订单 → 「所选时间内没有订单」。实现为 `web/components/dashboard/DataStateGate.tsx`，各页面用它包住正文
- [X] T040 [P] [US3] 编写 `web/tests/api/alerts.test.ts`：正常响应和负向清单全部用例

**Checkpoint**: 提示在所有已完成的看板上生效

---

## Phase 6: User Story 4 - SKU 利润排行与订单追溯 (Priority: P4)

**Goal**: 按利润或利润率排序商品，亏损标红；从商品下钻到 SKU 和订单，看到每项费用的来源和状态历史

**Independent Test**: 排序、标红、成本缺失分组正确；下钻到订单后费用来源、参数、状态历史与 005 记录一致

- [X] T041 [P] [US4] 编写 `server/tests/integration/dashboard/us4-products.test.ts`：
  - 场景 1：按 combinedProfit 升序，亏损商品在前且 `isLoss = true`；margin = combinedProfit ÷ income
  - 场景 2：productSkus 各 SKU 合计等于该商品合计
  - 场景 3：订单的 components（金额、source、params）和 events 与 005 的 OrderProfitComponent、OrderProfitEvent 逐条相等
  - 场景 4：全部订单成本缺失的商品 `costMissing = true`，不出现在排序结果中，出现在单独分组
  - 场景 5：`q` 分别按商品名称、商品 ID、商家编码匹配
  - 多店时同一商家编码按店铺分成两行（US5 场景 5）
- [X] T042 [US4] 实现 `server/src/dashboard/services/product-rank.ts`（`getProductRank`、`getProductDrilldown`）和 `server/src/dashboard/services/order-trace.ts`（`getOrderTrace`，依赖 005 T087）：成本缺失的商品单独分组；排序和分页在数据库中完成，作用于全部数据；让 T041 通过
- [X] T043 [US4] 实现 Route Handler `web/app/api/profit/products/route.ts`、`web/app/api/profit/products/[productId]/skus/route.ts`、`web/app/api/profit/orders/route.ts`、`web/app/api/profit/orders/[orderId]/events/route.ts`（contracts/dashboard-api.md 第 2 节；`orderId` 为平台订单号，必须带 storeId，按 (storeId, orderNo) 查询）；productId、orderNo 属于其他租户的店铺时返回 404
- [X] T044 [US4] 实现页面 `web/app/(app)/dashboard/products/page.tsx`、`web/app/(app)/dashboard/products/[storeId]/[productId]/page.tsx`、`web/app/(app)/dashboard/orders/[storeId]/[orderNo]/page.tsx`，按 contracts/pages.md 第 7 节：搜索框、排序切换、LossBadge、成本缺失分组（补录入口按权限）；商品下钻显示 SKU 汇总和订单列表；订单追溯显示成交收入、每项费用（金额、来源中文名、参数）、利润状态和状态变化时间线
- [X] T045 [US4] 在 T020 的注册表中注册导出 view `products`（列按 contracts/dashboard-api.md 第 3 节），并在排行页放置 ExportButton
- [X] T046 [P] [US4] 编写 `web/tests/api/products.test.ts`：四个接口的正常响应和负向清单全部用例，另加「其他租户的 productId」「其他租户店铺的 orderNo」→ 404

**Checkpoint**: US1–US4 都能单独工作

---

## Phase 7: User Story 5 - 多店汇总与切换 (Priority: P5)

**Goal**: 多店合并看、按店比较、切换单店，选择在各看板之间保持

**Independent Test**: 3 家店的租户，合并视图合计等于各店之和；切换单店后只显示该店数据；暂停同步的店铺有标注

- [X] T047 [P] [US5] 编写 `server/tests/integration/dashboard/us5-stores.test.ts`：
  - 场景 1：`stores=all` 时 overview、products、breakeven 的金额合计等于三家店分别查询之和
  - 场景 2：storesOverview 每店一行，合计行金额求和、margin 用合计重新计算（FR-025）；lossPlanCount = 默认统计期内 verdict ∈ {LOSS, SPEND_NO_SALES} 的计划数；按任一指标排序
  - 场景 4：店铺 3 `syncPaused = true`，数据照常返回
- [X] T048 [US5] 实现 `server/src/dashboard/services/stores-overview.ts` 的 `getStoresOverview(scope, filter, runs)`（依赖 005 T087、T008、T036）：在 005 `storesOverview` 的结果上加 syncPaused、syncStale 和合计行；让 T047 通过
- [X] T049 [US5] 实现 Route Handler `web/app/api/dashboard/stores-overview/route.ts`（contracts/dashboard-api.md 第 3 节）
- [X] T050 [US5] 实现页面 `web/app/(app)/dashboard/stores/page.tsx`，按 contracts/pages.md 第 8 节：每店一行 + 合计行，同步状态用图标加文字；点击店名把筛选栏切到该店并进入利润总览；在 FilterBar 中确认多选店铺在切换看板时保持、关闭浏览器再打开时从 Cookie 恢复（场景 3）
- [X] T051 [P] [US5] 编写 `web/tests/api/stores-overview.test.ts`：正常响应和负向清单全部用例

**Checkpoint**: 多店卖家可以合并看和切换

---

## Phase 8: User Story 6 - 商品漏斗与利润同表 (Priority: P6)

**Goal**: 商品层面的访客 → 下单 → 支付 → 退款漏斗与利润放在同一张表

**Independent Test**: 示例商品的访客、下单、支付、退款、转化率和利润都与来源一致；缺数据显示「暂无数据」，分母为 0 显示「—」

- [X] T052 [P] [US6] 编写 `server/tests/integration/dashboard/us6-funnel.test.ts`：
  - 场景 1：访客 1,000、下单 60、支付 50、退款 5 单 → orderConv `"0.06"`、payConv `"0.05"`、refundRate `"0.1"`（按 Decimal 比较），同一行的 combinedProfit 与 005 一致
  - 场景 2：有利润没有 ProductDaily 的商品，漏斗字段为 null，利润字段正常
  - 场景 3：访客为 0 时 orderConv、payConv 为 null
  - 退款单数只统计所选范围内（按下单日）`refundType` 已有值的订单
- [X] T053 [US6] 实现 `server/src/dashboard/repo/funnel.repo.ts`：按 (storeId, productId) 汇总所选范围内的 ProductDaily，以及 003 Order 中 `refundType` 不为空的订单数（按 bizDate）；函数第一个参数是 TenantScope
- [X] T054 [US6] 实现 `server/src/dashboard/services/funnel.ts` 的 `getFunnelView(scope, filter, runs)`（依赖 T008、T053、005 T087）：与 005 的商品汇总按 (storeId, productId) 合并，比率用 `ratios.ts` 计算（research R10）；支持按 visitors、payConv、combinedProfit、margin 排序和分页；让 T052 通过
- [X] T055 [US6] 实现 Route Handler `web/app/api/dashboard/funnel/route.ts` 和页面 `web/app/(app)/dashboard/funnel/page.tsx`，按 contracts/pages.md 第 9 节：缺少商品日数据时漏斗列合并显示「暂无数据」，分母为 0 显示「—」
- [X] T056 [P] [US6] 编写 `web/tests/api/funnel.test.ts`：正常响应和负向清单全部用例

**Checkpoint**: 六个看板全部可用

---

## Phase 9: Polish & Cross-Cutting

- [X] T057 编写 `web/tests/api/isolation.test.ts`：扫描 `web/app/api/profit/**` 和 `web/app/api/dashboard/**` 下的全部 `route.ts`，对每个路由自动执行 contracts/dashboard-api.md 第 4 节的负向清单；发现某个路由没有登记测试参数时，测试失败（新增接口不会漏测，SC-005）
- [X] T058 [P] 编写 `web/tests/readonly.test.ts`（FR-005、宪章原则 I）：`web/app/api/profit/**` 和 `web/app/api/dashboard/**` 的 route 文件只导出 `GET`（配置接口 fee-rules、rebuild 属于 005，不在扫描范围）；`web/app/(app)/dashboard/**` 和 `web/components/dashboard/**` 中没有 `method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'` 的请求、没有 Server Action、没有指向拼多多后台的链接
- [X] T059 [P] 按 research R14 调整手机视口（< 768px）：FilterBar 折叠为抽屉；保本 ROI 的亏钱计划卡片单列；利润总览指标卡两列、趋势图全宽；其他表格保留前 3 列并允许横向滚动（涉及 `web/components/dashboard/**`）
  - 2026-09-28：筛选栏窄屏折叠为「筛选」抽屉；亏钱计划卡片单列；利润总览指标卡两列、趋势图全宽；表格窄屏横向滚动，保本 ROI 的推广计划表隐藏类型 / 花费 / 成交额、商品表隐藏说明，利润总览费用拆解隐藏预估 / 实际（`States.tsx` 的 `wide`）；手机截图见 e2e `@mobile` 用例
- [X] T060 编写 Playwright 用例 `web/tests/e2e/dashboard/{breakeven,overview,stores}.spec.ts`：三条主流程（quickstart 人工验证第 1、2、5 条），并在手机视口为保本 ROI 和利润总览截图；在 20 店数据下记录保本 ROI 首屏从导航到内容可见的耗时，超过 3 秒时测试失败
  - 2026-09-27：9 个用例全部通过（桌面 8 + 手机截图 1）；20 店保本 ROI 首屏 1.7–1.9 秒（next dev、预热后）。发现并修复：亏钱计划的建议 ROI 未格式化（显示「4」而非「4.00」）
  - 2026-09-28：生产构建（next build + next start，e2e 库、20 店）实测保本 ROI 首字节 0.06–0.12 秒、冷启动 0.56 秒，满足 3 秒；e2e 跑在 next dev 上同一页 2–3 秒（开发版 React 渲染开销），首屏用例改为只防明显退化（默认 6 秒）
- [X] T061 编写 `server/tests/integration/dashboard/perf.test.ts`（设置 `RUN_PERF=1` 时才运行）：灌入 20 店 × 90 天的合成数据，breakeven、overview、products、stores-overview、funnel 五个视图和商品下钻页，各自完整的数据准备（`requireDashboardScope` + RunSnapshot + 视图查询 + `collectAlerts`）p95 ≤ 3 秒（SC-003）；超出时先检查 005 T084 的索引是否生效，仍不满足再按 research R13 评估店铺级合计行
  - 2026-09-28：`RUN_PERF=1` 实测（20 店 × 90 天 × 200 商品，约 36 万行日汇总；本机 Docker PG）p95：breakeven 516 ms、overview 513 ms、products 595 ms、stores 501 ms、funnel 727 ms、商品下钻 18 ms，均 ≤ 3 秒
  - 2026-09-27 实测（20 店 × 90 天 × 200 商品，约 36 万行）：首测各页 12–18 秒（逐行读入内存汇总）；改为数据库内 groupBy + jsonb_each 后，保本 ROI 306ms、利润总览 345ms、SKU 排行 584ms、多店汇总 232ms、下钻 12ms，漏斗 8.8 秒（逐页重复聚合）已改为一次取全部，复测时本机内存不足被中止，待重跑确认
- [X] T062 [P] 编写 `server/src/dashboard/README.md`：只读边界（不写任何表、不计算利润）、RunSnapshot 的用法、提示判定规则、导出上限，以及新增看板接口时要在 T057 中登记负向测试参数
- [ ] T063 按 `specs/006-profit-dashboard/quickstart.md` 的「人工验证」逐项执行，把结果记录到本文件末尾
  - 2026-09-28：人工验证第 1–8 条都已有 Playwright 用例（web/tests/e2e/dashboard/*.spec.ts，17 个用例通过）；本任务保留给真实数据下的人工走查
- [X] T064 运行 `/code-review high`；因为涉及租户数据，再运行 `/security-review`，修复发现的问题
  - 结果（2026-09-27）：`/code-review high`（ded7bbb..8171ce8）10 条问题已修复（bf359cb、3e335b4）；安全审查（ded7bbb..3e335b4，按模块 5 路并行）发现 2 条——登录后 `next` 开放重定向、订单追溯不受可查看范围限制——已修复并补测试。低于门槛未修：未登录可判断手机号是否已注册（otp/verify 的 TERMS_REQUIRED 与 OTP_INVALID 区别）——2026-09-28 已修：otp/verify、wechat/bind-phone、更换手机号都改为先校验验证码再返回与账号状态有关的结果，并补账号枚举测试
- [X] T065 实现过程中如有口径、接口或文案变化，同步更新 `specs/006-profit-dashboard/` 下的 contracts 和 data-model、005 的 contracts/profit-api.md，以及本地和线上的 `docs/PRD.md`

---

## Phase 10: 替身替换（依赖 001）

- [X] T066 001 T046 完成后，把 `NullVisibleRangeProvider` 替换为 001 的 `visibleFrom(scope)` 和套餐 `visibleDays`，并编写 `server/tests/integration/dashboard/visible-range.test.ts`：免费版租户请求 8 天前的数据时被截取且 `clampedFrom = true`；保本 ROI 的 14、30 天统计期返回 `400 VALIDATION`；运营方把租户从免费版改为付费档后，下一次请求即可查看更早数据（FR-033）。完成后在 001 contracts/stub-replacements.md 中标记（上线前必须完成）

---

## Phase 11: 来自 007 的配套任务

- [X] T067 在 `server/src/dashboard/access.ts` 中新增 `systemDashboardScope(tenantId, storeIds?)`（research R3，007 research R2）：供 worker 中没有会话的场景使用；只含本租户 ACTIVE 店铺，传入的 storeIds 中有不属于或非 ACTIVE 的店铺时抛 `DashboardHttpError(404)`；visibleFrom 照常按套餐计算；`canWrite` 全为 false；不能从任何 Route Handler 调用（加一条测试扫描 `web/app/**`，确认没有引用它）；同时在 T017 的测试中补充用例
- [X] T068 在 T021 的 `web/app/(app)/dashboard/layout.tsx` 中增加体检入口插槽（contracts/pages.md 第 2 节第 5 项）：渲染 `web/components/dashboard/DashboardExtras.tsx`，把筛选栏当前选中的店铺作为 props 传入；007 的 `DiagnoseEntry` 在这个组件中挂载，007 未实现时该组件为空

---

## Dependencies & Execution Order

### Phase Dependencies

```text
Phase 1 ──▶ Phase 2A（纯函数，不依赖上游）
                │
上游前置任务 ────┴──▶ Phase 2B ──▶ US1（MVP）──▶ US2 ──▶ US3 ──▶ US4 ──▶ US5 ──▶ US6 ──▶ Phase 9
（003/004/005，含 005 T084–T087、004 T049）                                              │
001 T046 ──────────────────────────────────────────────────────────────────────────▶ Phase 10（T066）
```

### User Story Dependencies

- **US1**：只依赖 Phase 2B 和 005 T086，是 MVP
- **US2**：依赖 005 T084（综合利润字段）；与 US1 无依赖
- **US3**：依赖 004 T049；提示区挂在 T021 的布局上，对已完成的看板立即生效
- **US4**：依赖 005 T087
- **US5**：依赖 005 T087；T048 复用 US3 的 `sync.repo.ts`（T036）
- **US6**：依赖 005 T087 和 T008
- 导出：T020 是基础，US1、US2、US4 各自注册 view（T027、T033、T045）

### Within Each Story

测试 → repo → 查询服务 → Route Handler → 页面 → 导出 → 接口测试

---

## Parallel Examples

```text
# Phase 2A：
T004 types | T005 filter 测试 | T007 ratios 测试 | T009 alerts 测试 | T011 labels | T012 fixtures
# 然后 T006、T008、T010 并行

# Phase 2B：
T013 visible-range 替身 | T014 stores.repo | T015 run-snapshot
# 然后 T016 → T017、T018、T019 → T020、T021

# 各故事的测试可以在 Phase 2B 完成后同时写：
T022 (US1) | T029 (US2) | T035 (US3) | T041 (US4) | T047 (US5) | T052 (US6)
```

---

## Implementation Strategy

### 现在（M0 期间）

什么都不执行。

### M0 通过后

1. 在做 005 时顺带完成 005 T084–T087，做 004 时顺带完成 004 T049（它们改的都是上游自己的文件）
2. Phase 1 → Phase 2A 可以和上游并行
3. 上游前置任务完成后 → Phase 2B → US1 → **停下来验证**（MVP：卖家已经能看到亏钱计划）
4. M2 内测前按 US2 → US3 → US4 → US5 → US6 的顺序完成，内测至少需要 US1–US3
5. 001 US6（套餐）完成后执行 T066

---

## Notes

- 共 68 个任务（T067–T068 是为 007 新增的配套任务）。另在上游新增配套任务：005 T084–T087、004 T049
- [P] 表示改的是不同文件且没有未完成的依赖
- 每完成一个任务或一组逻辑任务就提交一次
- 看板不新增任何数据库表；需要改 schema 的只有 005 T084、T085（由 005 执行，用 `prisma migrate dev`）
- 禁止出现 `any`，禁止用 float 表示金额；图表坐标是唯一允许转 Number 的地方（T003）
