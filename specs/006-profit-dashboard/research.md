# Research: 利润看板

**Feature**: 006-profit-dashboard | **Date**: 2026-09-27 | **Spec**: [spec.md](./spec.md)

沿用 005 research R1（pnpm workspace：`server` 包 + `web` 应用）、003 research R13（web 骨架由 003 建立）、
001 research R1/R2/R8/R11/R12（会话、成员校验、权限矩阵、可查看天数、运营方隔离）。下面只记录 006 新增的决定。

---

## R1. 渲染方式：Server Components 读数据，URL 保存筛选条件

- **Decision**:
  - 看板页面放在 `web/app/(app)/dashboard/**`，页面是 Server Component：从 URL 的 searchParams 读取筛选条件
    （`stores`、`from`、`to`、`preset`、`granularity`、`basis`、`window`、`sort`、`page`），
    解析会话后直接调用 `server` 包的 `dashboard` 查询服务，服务端渲染出表格和数字。
  - 只有交互部分是 Client Component：筛选栏（改 URL）、趋势图、排序切换、展开行、导出按钮。
  - 同一套查询服务同时供 Route Handler 使用（R2），页面和 HTTP 接口走同一条鉴权和查询路径。
- **Rationale**: 首屏不需要客户端再发请求，满足 SC-003 的 3 秒；筛选条件放在 URL 里，刷新、后退、分享链接都能还原；
  不用引入客户端数据请求库。
- **Alternatives**: 全部客户端渲染 + TanStack Query（多一个依赖，首屏要多一次往返）；
  只做 Route Handler、页面从浏览器调接口（两次往返，且页面与接口重复处理筛选条件）。

## R2. 005 读接口的 Route Handler 由 006 实现

- **Decision**: `web/app/api/profit/**` 按 005 contracts/profit-api.md（含本功能的扩充，见 contracts/dashboard-api.md）实现，
  每个 handler 都是三步：`requireDashboardScope(request)` → 校验参数（zod）→ 调用查询服务并把 Decimal 转成字符串输出。
  另外新增 `web/app/api/dashboard/**`（多店汇总、提示、漏斗、导出）。
  跨租户和越权的负向测试（返回 404）在本功能完成（005 quickstart 第 47 行交给 006）。
- **Rationale**: 页面自己用不到这些 HTTP 接口，但 007 的问数助手（第二阶段）、导出下载和下钻分页需要它们；
  005 已经把 HTTP 层留给 006。

## R3. 统一的鉴权入口 `requireDashboardScope`

- **Decision**: `server/src/dashboard/access.ts`：
  1. 用 001 的 `SessionResolver` 从 `sid` 解析 `{userId, tenantId, role}`；运营方会话（`op_sid`）不被接受，返回 401（001 R12）
  2. `PermissionChecker.can(scope, userId, 'dashboard.read')`，不通过返回 403
  3. 请求中的每个 `storeId` 都必须属于该租户，并且店铺状态为 ACTIVE（UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 和已永久删除的都不算）；**任何一个不满足，整个请求返回 404**，与店铺不存在时完全一致
  4. 返回 `DashboardScope { tenantId, userId, role, storeIds, visibleFrom, canWrite: {cost, sellerFee} }`
  另外提供 `systemDashboardScope(tenantId, storeIds?)`，供 worker 中没有会话的场景使用（007 的体检和每日摘要）：只含 ACTIVE 店铺，visibleFrom 照常按套餐计算，canWrite 全为 false
  页面在 401 时跳转登录，在 404 时显示「店铺不存在」。
- **Rationale**: 宪章原则 II；「用 404 不用 403」沿用 005 profit-api 的约定，避免泄露其他租户店铺是否存在。

## R4. 同一次请求读同一个 run（重算时不出现新旧混合）

- **Decision**: 请求开始时一次性读取所选店铺的 `StoreProfitState`，得到 `RunSnapshot { [storeId]: {activeRunId, rebuilding} }`，
  这次请求内的所有利润查询都显式传入这个快照，不再各自读取 activeRunId。
  `rebuilding = rebuildingRunId != null`，为 true 的店铺在页面上显示「重算中」。
- **Rationale**: 一个页面要执行 3–6 个查询；如果每个查询各自读 activeRunId，005 在两次查询之间切换 run 时，
  同一页会同时出现新旧结果，违反 FR-020。一次快照只多一次主键查询。
- **跨功能影响**: 005 `profit-query.service` 的查询函数增加可选参数 `runs?: RunSnapshot`，不传时保持原行为。

## R5. 综合利润由 005 在日汇总中直接提供

- **Decision**: 综合利润的定义：订单 `actualProfit` 有值（已对账）时取实际利润，否则取预估利润；成本缺失的订单不计入。
  005 在写 ProfitDaily 时一并写入 `combinedProfit`、`settledOrderCount`、`settledIncome`，
  `byFeeKind` 的每个费用项增加 `combined`（该订单已对账时取 ACTUAL 行，否则取 ESTIMATED 行）。
  看板只读取，不自己合成（FR-001）。
- **Rationale**: 综合利润必须逐单判断口径，看板从日汇总的两个合计无法反推；在 005 写汇总时顺带计算，成本最低。
- **跨功能影响**: 005 spec FR-019、data-model C8、contracts/profit-api.md 同步修改（本 plan 已改），005 的对应任务在 006 tasks 中列为配套任务。

## R6. 数据可信度提示的判定规则

- **Decision**: `dashboard/alerts.ts` 的 `collectAlerts(scope, runs, range)` 汇总四类提示，每类都按店铺给出：

  | 提示 | 判定 | 数据来源 |
  |---|---|---|
  | 同步超时 | 店铺 `syncEnabled = true`，并且 ORDER / BILL / PROMO / PRODUCT 任一类的 `lastSuccessAt` 早于 24 小时前；从未成功时，以 `Store.boundAt` 起算 | 003 SyncStatus、001 Store |
  | 已暂停同步 | `syncEnabled = false`（套餐降级；待删除的店铺已不在看板中，见 R3），此时不再显示同步超时 | 001 Store |
  | 面单包材未设置 | 004 `getSellerFeeStatus(scope, storeId).configured = false` | 004 |
  | 成本覆盖率不足 | 所选范围的 `costCoverage < 0.95`（Decimal 比较） | 005 summary |
  | 重算中 | RunSnapshot 中 `rebuilding = true` | 005 StoreProfitState |
  | 首次同步中 | 店铺绑定不满 24 小时，并且还没有任何一类报表成功过 | 003、001 |

  「数据更新于」：所选店铺 ORDER 类 `lastSuccessAt` 中最早的一个（最保守的时间）。
- **Rationale**: 规则集中在一个纯函数里（输入为各来源的原始值），可以对每条规则单独写单元测试，覆盖 SC-004。
- **跨功能影响**: 004 需要导出一个只读函数 `getSellerFeeStatus(scope, storeId) → {configured}`（004 T039 的页面已经需要同样的判断，抽成服务函数即可）。

## R7. 套餐可查看范围

- **Decision**:
  - `visibleFrom` 在 `requireDashboardScope` 中取一次（001 R11），日期范围 `from = max(from, visibleFrom)`，被截取时页面显示「升级后可查看更早数据」
  - 保本 ROI 统计期：只允许 `window ≤ visibleDays` 的选项（免费版 7 天时只有 1、7 天可选）
  - 不缓存 `visibleFrom`，每次请求都重新读取，因此套餐变更后下一次加载页面立即生效（FR-033）；
    **006 不需要订阅 `plan.changed`**
  - 005 在「样本不足时把统计窗口扩到 30 天」得到的保本 ROI 属于计算口径，看板照常显示结果和实际天数，
    但不展示窗口外的任何明细行；这不算展示超范围数据（SC-006 针对的是明细和汇总的日期范围）
  - 001 US6 实现之前（M2 内测阶段所有租户都是内测套餐），`VisibleRangeProvider` 使用返回 `null`（不限）的替身，
    受 `assertNoStubsInProduction` 约束
- **跨功能影响**: 001 contracts/events.md 中 `plan.changed` 的订阅方去掉 006；001 contracts/stub-replacements.md 增加 `VisibleRangeProvider` 一行。

## R8. 看板偏好保存在 Cookie 中

- **Decision**: 用户上次选择的店铺、日期预设、粒度、日期口径、统计期保存在 Cookie `dash_pref`（按租户分键、JSON、`SameSite=Lax`、1 年）中。
  打开看板没有带筛选参数时，用 Cookie 中的值补全；读取时过滤掉已经不属于该租户的 storeId。
- **Rationale**: 不需要新增业务表，也就不用参与 001 的 purge 流程；偏好丢失不影响数据正确性。
  代价是换一台电脑或换一个浏览器时不会保留，内测阶段可以接受。
- **Alternatives**: 新增 DashboardPreference 表（需要迁移、租户删除时要清理、要加入 purgeAck 的模块列表，收益不大）。
- **Spec 影响**: FR-003「按用户记住上次的选择」改为「在同一浏览器中按租户记住上次的选择」（本 plan 已改）。

## R9. 多店汇总与合并视图的计算

- **Decision**:
  - 金额合计由数据库对 ProfitDaily 求和（Decimal 列），比率类指标（利润率、覆盖率、转化率）在服务层用合计后的金额重新相除，不对各店比率做平均（FR-025）
  - 多店汇总页每家店一行，亏钱计划数取该店默认统计期（7 天，受 R7 限制）的 PlanProfitability 中 `verdict ∈ {LOSS, SPEND_NO_SALES}` 的数量
  - 合并视图的 SKU 排行按「店铺 + 商品」分行（US5 场景 5），不跨店合并同一商家编码
- **Rationale**: 按店分行可以避免跨店合并时成本口径不一致的问题，也和保本 ROI 按店计算一致。

## R10. 商品漏斗的数据

- **Decision**: 漏斗数据来自 003 ProductDaily（访客、下单人数、支付人数、支付件数、支付金额），
  退款单数来自 003 Order：在所选范围内（按下单日）`refundType` 已有值的订单数。
  转化率：下单转化率 = 下单人数 ÷ 访客数，支付转化率 = 支付人数 ÷ 访客数，退款率 = 退款单数 ÷ 支付订单数（与 spec US6 场景 1 一致）；
  分母为 0 时返回 null，页面显示「—」。利润列来自 005 的商品汇总，按 (storeId, productId) 合并。
- **Rationale**: 这些都是计数和比率，不属于利润口径，在 006 的只读查询中计算即可。
  支付订单数用 ProfitDaily 的 `orderCount`（与退款单数同一口径：按下单日、同一批订单）。

## R11. 导出 Excel

- **Decision**: `GET /api/dashboard/export?view=overview|products|loss-plans&...` 与页面使用同一套筛选参数和查询服务，
  在请求线程中同步生成 xlsx 后直接下载，不落盘、不保存。
  - 单次导出上限 20,000 行，超过时返回 `413 EXPORT_TOO_LARGE`，提示缩小范围
  - 单元格写入按展示规则取整后的数字（金额 2 位、ROI 2 位、比率写成百分数 1 位），与页面一致（FR-035）
  - 文件名：`{看板名}_{店铺或"全部店铺"}_{from}_{to}.xlsx`
  - xlsx 库沿用 004 选定的库（M1 开工时由 004 核对），不另外引入
- **Rationale**: 20 店 × 数百商品的排行也只有几千行，同步生成在 1–2 秒内完成；宪章要求走队列的是报表解析、利润计算和 AI 体检，导出不在其中。
- **Alternatives**: 走队列生成后下载（需要保存文件、轮询状态，对这个数据量不划算）。

## R12. 图表与展示格式化

- **Decision**:
  - 趋势图用 Recharts（React 组件，满足折线 + 柱状的需求），版本在 M1/M2 开工时用 Context7 核对
  - 所有金额和比率在服务端以字符串传给页面，文字、表格、提示框都用 005 T006 的 `fmtMoney`、`fmtRoi`、`fmtPct` 格式化
  - 图表只在计算像素位置时把字符串转成 Number，坐标轴刻度和提示框文字仍用格式化函数，不显示浮点误差
  - 亏损标红同时带文字或图标（FR-006）：统一组件 `<LossBadge>`、`<SignedMoney>`
- **Rationale**: 宪章原则 III 要求只在展示层取整；画图本身就是展示层。
- **Alternatives**: ECharts（功能更多，但对 MVP 的一两个图偏重）。

## R13. 性能

- **Decision**:
  - ProfitDaily 需要索引 `(tenantId, runId, dateBasis, bizDate)` 和 `(tenantId, runId, dateBasis, productId, bizDate)`，
    由 005 T084 建立（为 006 新增的配套任务）
  - 20 店 × 90 天 × 约 200 个商品约 36 万行，按店求和在 Postgres 中为百毫秒级；首屏的 3–6 个查询在一个请求内并行执行
  - 列表分页在数据库中完成：先排序、再分页（边界情况「排序作用于全部数据」）
  - 性能测试（`RUN_PERF=1`）：灌入 20 店 × 90 天的合成数据，六个看板各自完整的数据准备（鉴权、RunSnapshot、视图查询、提示区查询）p95 ≤ 3 秒（SC-003）；另在 Playwright 中对保本 ROI 首屏记录一次端到端耗时
  - 如果实测超出，再为 ProfitDaily 增加店铺级合计行，当前不做
- **Rationale**: YAGNI；先用索引满足，数据量增长后再加预聚合。

## R14. 手机浏览器

- **Decision**: 使用 Tailwind 响应式布局：宽度小于 768px 时，筛选栏折叠成抽屉，表格只保留关键列并支持横向滚动；
  保本 ROI 看板和利润总览必须在手机上可读（spec Assumptions），其余看板不单独适配。
- **Rationale**: 卖家常在手机上看数，但 MVP 不做 App。

## R15. 测试策略

- **Decision**: 使用 Vitest，沿用 005 R13 的 docker compose（Postgres + Redis）。
  - **单元测试**：`alerts.ts` 的判定规则；筛选参数解析与截取（visibleFrom、统计期限制）；比率重新计算；漏斗除零
  - **集成测试**：灌入 005/003 结果表的合成数据 → 调用查询服务 → 与期望逐项比对（SC-002）；重算中切换 run 时同一次请求不混合（R4）
  - **接口负向测试**：每个 `/api/profit/**`、`/api/dashboard/**` 路由都覆盖：其他租户的 storeId → 404；混入一个其他租户的 storeId → 404；
    运营方会话 → 401；未登录 → 401（SC-005）
  - **页面端到端**：Playwright 跑三条主流程（保本 ROI 亏钱计划、利润总览切换粒度与导出、多店切换），各看板在手机视口截图
  - **只读检查**：一个测试扫描 `web/app/(app)/dashboard/**`，确认没有调用任何写接口（FR-005）
- **Rationale**: 宪章原则 II 要求越权负向测试；SC-002 要求数字与来源一致。
