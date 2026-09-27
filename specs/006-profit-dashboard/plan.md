# Implementation Plan: 利润看板（保本 ROI / 利润总览 / SKU 排行 / 多店汇总 / 商品漏斗）

**Branch**: `006-profit-dashboard` | **Date**: 2026-09-27 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/006-profit-dashboard/spec.md`

## Summary

在 web 端为卖家提供六个只读视图：保本 ROI（首页）、利润总览、SKU 利润排行与订单追溯、多店汇总、商品漏斗，
并在所有页面统一显示数据可信度提示（同步超时、面单包材未设置、成本覆盖率不足、重算中）。

技术上，看板**不新增数据库表、不计算利润**：页面是 Next.js Server Component，从 URL 读取筛选条件，
经统一的 `requireDashboardScope`（会话 → 权限 → 店铺归属 → 可查看范围）后，调用 `server` 包里新增的 `dashboard` 只读查询层；
查询层组合 005 的利润结果、003 的同步状态 / 商品日数据 / 实时推广快照、004 的费用配置状态。
同一次请求先取一次 RunSnapshot，保证重算切换时不出现新旧混合。005 读接口的 Route Handler 和本功能新增的接口也在这里实现，
并负责跨租户负向测试。综合利润等少量字段由 005 在写日汇总时补充。

## Technical Context

**Language/Version**: TypeScript（严格模式，`noUncheckedIndexedAccess`），Node.js 22 LTS（沿用 005 R14）

**Primary Dependencies**: Next.js App Router（Server Component + Route Handler）、Tailwind、Recharts（趋势图，research R12）、zod、decimal.js；
xlsx 库沿用 004 的选择（research R11）；版本在开工时用 Context7 核对

**Storage**: 不新增表。只读 PostgreSQL 中 001/003/004/005 的表；看板偏好存在 Cookie（research R8）

**Testing**: Vitest（单元、集成、Route Handler 负向测试）；Playwright（三条主流程 + 手机视口）；`RUN_PERF=1` 性能测试

**Target Platform**: 与 web 应用同一进程部署（香港 VPS，Docker + PM2）；桌面浏览器优先，手机浏览器可读（research R14）

**Project Type**: Web 应用（pnpm workspace 的 `web` 应用 + `server` 包中的只读查询层）

**Performance Goals**: 20 店 × 90 天的租户，打开任一看板或切换筛选后 3 秒内看到数据（SC-003，p95）

**Constraints**: 只读，不提供任何平台写操作（FR-005）；tenantId 只取自会话；Decimal 字符串传到展示层才取整；
导出单次 ≤ 20,000 行；页面数字与 005/003 来源一致（SC-002）

**Scale/Scope**: MVP 期间 5–50 个租户，每租户 1–20 店；7 个页面路由；`/api/dashboard/**` 下 5 个新增接口，005 读接口中新增 1 个（skus）、扩充 4 个

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 只读本租户店铺的结果数据，不涉及买家个人信息（003 已剥离）；看板和接口没有任何写平台后台的操作，建议只作文字（FR-005），另有测试扫描看板代码确认不调用写接口（research R15） | ✅ |
| II 多租户隔离 | `requireDashboardScope` 从会话取 tenantId，逐个校验 storeId 归属，任一不属于即 404；运营方会话 401；所有读取走带 TenantScope 的 repo 与 Prisma 守卫；每个接口都有跨租户负向测试（contracts/dashboard-api.md 第 4 节）。看板不发起耗资源动作；导出是同步只读查询，有行数上限 | ✅ |
| III 钱的精度与口径可追溯 | 不在看板计算利润，只读 005 结果（FR-001）；金额以 Decimal 字符串传递，只在展示层用 005 的格式化函数取整，图表只在画像素时转 Number（R12）；比率由合计金额重新计算；订单追溯显示每项费用的来源和参数；预估 / 实际分开展示，综合利润由 005 逐单合成（R5） | ✅ |
| IV 报表解析防改版 | 不涉及报表解析；同步超时和失败原因通过提示区对卖家可见（R6），对应 002 US4 | ✅（不适用部分已说明） |
| V 平台适配器可扩展 | 看板只认 005 的 FeeKind / Verdict / Source 枚举和 003 的 kind 枚举，展示文案按枚举映射，没有按平台的分支；计划类型文案来自数据 | ✅ |
| VI 阶段门控 | 本 plan 只产出设计文档；`/speckit-implement` 要等 M0 判断点通过。没有引入新基础设施：Recharts 是页面组件库，xlsx 库沿用 004 | ✅（执行受阻于 M0，属预期） |

**Post-Design 复核**（Phase 1 之后）：
- 初稿计划新增 DashboardPreference 表，会让 006 进入 001 的 purge 流程和 purgeAck 模块列表；改为 Cookie（R8），不新增任何表。
- 初稿计划由看板从 ProfitDaily 的预估、实际两个合计推算综合利润，这在口径上是错的（需要逐单判断），也违反 FR-001；改为由 005 写入（R5）。
- 复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/006-profit-dashboard/
├── plan.md              # 本文件
├── research.md          # Phase 0：R1–R15 决定
├── data-model.md        # Phase 1：读取的上游数据、上游补充字段、视图模型、校验规则
├── quickstart.md        # Phase 1：验证步骤
├── contracts/
│   ├── dashboard-api.md # HTTP 接口：005 读接口的扩充 + 新增接口 + 负向测试清单
│   └── pages.md         # 路由、布局、提示文案、各看板状态
├── checklists/requirements.md
└── tasks.md             # Phase 2（/speckit-tasks 生成）
```

### Source Code (repository root)

```text
server/
├── src/
│   ├── dashboard/                     # 006 新增：只读查询层，不写任何表
│   │   ├── access.ts                  # requireDashboardScope（R3）
│   │   ├── filter.ts                  # URL 参数解析、visibleFrom 截取、统计期限制（data-model C2、D）
│   │   ├── run-snapshot.ts            # 一次请求一个 RunSnapshot（R4）
│   │   ├── alerts.ts                  # 提示判定的纯函数 + 组装（R6）
│   │   ├── ratios.ts                  # 按合计重新计算比率、除零返回 null（R9、R10）
│   │   ├── repo/                      # 读 003 SyncStatus / ProductDaily / Order / PromoRealtimeSnapshot，读 001 Store
│   │   ├── services/                  # breakeven-view、overview-view、product-rank、stores-overview、funnel、export
│   │   └── stubs/visible-range.ts     # 001 US6 前的替身（R7）
│   ├── profit/services/profit-query.service.ts   # 005 文件；006 配套任务扩充（data-model B3）
│   └── costs/services/seller-fee-status.ts       # 004 模块；006 配套任务新增（data-model B4）
└── tests/
    ├── fixtures/dashboard/            # 合成数据与 seed 脚本
    ├── unit/dashboard/
    └── integration/dashboard/         # 含 perf 测试（RUN_PERF=1）
web/
├── app/
│   ├── (app)/dashboard/               # 页面（contracts/pages.md）
│   │   ├── layout.tsx                 # FilterBar + AlertStack + 页脚
│   │   ├── breakeven/ overview/ products/ orders/ stores/ funnel/
│   ├── api/profit/**                  # 005 读接口的 Route Handler（R2）
│   └── api/dashboard/**               # 新增接口
├── components/dashboard/              # FilterBar、AlertStack、LossBadge、SignedMoney、TrendChart、ExportButton…
│   （SellerFeeBanner 由 004 提供，AlertStack 中复用）
└── tests/
    ├── api/                           # Route Handler 测试与负向清单
    └── e2e/dashboard/                 # Playwright
```

**Structure Decision**: 沿用 005 R1 的 `server` + `web` 两包结构和 003 R13 建立的 web 骨架。
查询逻辑放在 `server/src/dashboard`，页面和 Route Handler 都调用它，保证两条路径的鉴权和口径一致；
`web` 里只有渲染和参数传递。

## 跨功能影响（本 plan 已同步修改文档，对应任务在 006 tasks 中列为配套任务）

| 功能 | 修改 | 依据 |
|---|---|---|
| 005 | spec FR-019 增加综合利润；data-model C8 增加 combinedProfit、settledOrderCount、settledIncome、promoPendingCount、byFeeKind.combined 及两个索引；C10 增加 productDetail；contracts/profit-api.md 按 006 contracts/dashboard-api.md 第 2 节扩充 | R4、R5、R13 |
| 004 | 新增只读函数 `getSellerFeeStatus(scope, storeId)`，供看板提示使用 | R6 |
| 001 | contracts/events.md 中 `plan.changed` 的订阅方去掉 006；contracts/stub-replacements.md 增加 `VisibleRangeProvider` 一行 | R7 |
| 006 spec | FR-003「按用户记住」改为「在同一浏览器中按租户记住」 | R8 |

**依赖顺序**：`dashboard/filter.ts`、`alerts.ts`、`ratios.ts` 是纯函数，可以最先完成并测试；
查询服务需要 005 的结果表（含本 plan 的补充字段）、003 的 SyncStatus / ProductDaily / PromoRealtimeSnapshot、004 的 `getSellerFeeStatus` 先落地；
页面依赖 001 最小集合的登录和会话。

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
