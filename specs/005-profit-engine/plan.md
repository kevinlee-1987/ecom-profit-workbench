# Implementation Plan: 利润引擎（预估 / 对账 / 冲回 + 保本 ROI）

**Branch**: `005-profit-engine` | **Date**: 2026-09-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-profit-engine/spec.md`

## Summary

为每笔订单计算预估利润，结算后按账单改为实际利润，退款时按退款类型冲回；按商品计算保本 ROI，并判定每个推广计划是否亏钱。

技术上的核心是一个**纯函数计算核心**（decimal.js 精确计算，用 fixture 和 M0 金样本测试），
每笔订单的利润都由 `computeOrder` 从输入整体推导（R15），与执行顺序无关；外层由 BullMQ 任务按店铺串行编排：增量重算在当前生效的 run 上按批次写入，全量重建写入新 run 后原子切换。
结果写入 PostgreSQL 的订单利润明细、日汇总、保本 ROI 和计划盈亏表，通过只读 HTTP 接口提供给 006 看板和 007 AI 体检。

## Technical Context

**Language/Version**: TypeScript（严格模式，`noUncheckedIndexedAccess`），Node.js 22 LTS

**Primary Dependencies**: Prisma、BullMQ、decimal.js、zod；web 侧使用 Next.js Route Handler（版本在 M1 开工时锁定，见 research R14）

**Storage**: PostgreSQL（金额 `Decimal(18,4)`，比率 `Decimal(12,8)`）；Redis（队列和店铺锁）

**Testing**: Vitest。核心单元测试；M0 金样本测试（没有样本时跳过）；docker compose 起 Postgres 和 Redis 跑集成测试

**Target Platform**: Linux 服务器（香港 VPS，Docker + PM2），worker 与 web 分进程部署

**Project Type**: Web 服务（pnpm workspace：`server` 包 + `web` 应用）

**Performance Goals**: 同步完成后 5 分钟内更新结果（SC-003）；单店 90 天约 3 万单，全量重建 ≤ 10 分钟（SC-004）

**Constraints**: 禁止 float；只读、不写平台后台；tenantId 只取自服务端；计算不在请求线程中执行

**Scale/Scope**: MVP 期间约 5–50 个租户，每租户 1–20 店，单店日订单 100–2000

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 只使用 003 已脱敏的自有店铺数据，Order 只保留省份；API 不提供写平台后台的接口；推广建议只作文字展示（FR-012） | ✅ |
| II 多租户隔离 | 所有入库表都有 tenantId（平台默认费率放在适配器代码里，不入库，R9）；repo 层要求传 TenantScope，Prisma Extension 兜底（R12）；任务 payload 的 tenantId 由服务端写入，worker 再校验店铺归属；重建前校验配额（001 落地前用替身，生产环境启动时拒绝替身，T077 负责替换）；集成测试包含跨租户负向用例 | ✅ |
| III 钱的精度与口径可追溯 | decimal.js + Decimal 列；最大余数法分摊；预估和实际分开存储；每个费用项记录来源和参数；从原始报表全量重建；M0 金样本测试 | ✅ |
| IV 报表解析防改版 | 引擎入口用 zod 校验输入，抛 `ProfitInputError`；未映射的账单类型和未识别的退款状态会告警（R9、R10） | ✅ |
| V 平台适配器可扩展 | 核心只认 FeeKind / RefundType 枚举；平台默认费率、账单映射、退款映射都放在 `adapters/pdd/` | ✅ |
| VI 阶段门控 | 本 plan 只产出设计文档；tasks 可以生成，但 `/speckit-implement` 要等 M0 判断点通过后才执行 | ✅（执行受阻于 M0，属预期） |

**Post-Design 复核**（Phase 1 之后）：data-model 初稿中平台默认 FeeRule 放在一张没有 tenantId 的公共表里，违反原则 II，
已改为默认值放在适配器代码中（R9）。复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/005-profit-engine/
├── plan.md              # 本文件
├── research.md          # Phase 0：R1–R15 决定
├── data-model.md        # Phase 1：输入 / 配置 / 结果实体、状态机、计算规则
├── quickstart.md        # Phase 1：验证步骤
├── contracts/
│   ├── core.md          # 纯函数签名与不变量
│   ├── jobs.md          # 事件与队列任务
│   └── profit-api.md    # HTTP 读接口与配置接口
├── checklists/requirements.md
└── tasks.md             # Phase 2（/speckit-tasks 生成）
```

### Source Code (repository root)

```text
pnpm-workspace.yaml
server/
├── prisma/
│   └── schema.prisma              # 005 新增：FeeRule, SellerFeeConfig, StoreProfitState, ProfitRun,
│                                  #   OrderProfit, OrderProfitComponent, OrderProfitEvent,
│                                  #   UnmatchedBillFlow, UnallocatedPromo, ProfitDaily,
│                                  #   ProductBreakeven, PlanProfitability
├── src/
│   ├── shared/
│   │   ├── decimal.ts             # Decimal 工具、最大余数法、展示层取整
│   │   └── tenant/                # TenantScope、Prisma tenant 守卫 Extension（001 会复用）
│   ├── adapters/
│   │   └── pdd/
│   │       ├── fee-defaults.ts    # 默认费率（M0 校准）
│   │       ├── bill-type-map.ts   # rawType → FeeKind
│   │       └── refund-type-map.ts # 原始退款状态 → RefundType
│   ├── profit/
│   │   ├── core/                  # 纯函数：computeOrder（唯一入口，R15）, estimate, matchCost,
│   │   │                          #   allocatePromo, reconcile, refund, breakeven, planVerdict,
│   │   │                          #   transition, schemas(zod)
│   │   ├── repo/                  # Prisma 读写，第一个参数都是 TenantScope
│   │   ├── services/              # 配置读写、配额校验、读接口查询（供 web 调用）
│   │   └── jobs/                  # BullMQ processors、事件订阅、店铺锁
│   └── worker.ts                  # worker 进程入口
├── tests/
│   ├── fixtures/profit/           # 合成 fixture（进 git）
│   ├── unit/profit/
│   ├── golden/                    # 读取 m0-validation/samples，没有样本时跳过
│   └── integration/profit/
└── docker-compose.test.yml
web/                               # API 骨架由 003 建立；005 只约定 contracts/profit-api.md，读接口的 Route Handler 在 006 实现
```

**Structure Decision**: 采用 pnpm workspace，`server/` 与 `web/` 两个包（R1），符合 CLAUDE.md 的目录约定。
005 的实现全部在 `server/` 内；`shared/tenant` 与 `shared/decimal` 是跨功能基础设施，
由 005 首次建立，001 实现时如需调整，回到本 plan 同步修订。

**依赖顺序**：`profit/core` 与 `adapters/pdd` 不依赖 003/004，可以最先完成并测试。
`repo` 和 `jobs` 需要 003 的 Order、BillFlow、PromoDaily 表和 004 的 CostRecord 表先落地，
字段要求见 data-model 第 A 节。

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
