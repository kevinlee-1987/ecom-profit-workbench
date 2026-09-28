# Implementation Plan: 淘宝 / 天猫平台接入

**Branch**: `009-taobao-platform` | **Date**: 2026-09-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/009-taobao-platform/spec.md`

## Summary

在同一个租户里同时管理拼多多店和淘宝平台的店（淘宝店、天猫店）。技术上分两部分：

1. **平台通用化**：把 001–008 中「只有拼多多」的假设去掉。这部分不依赖淘宝实测。
   - 服务端新建平台注册表，收拢报表子类、推广计划类型、利润口径、费用项名称、报表规格注册。
   - 店铺增加店铺类型，订单增加子订单号。
   - 费率覆盖按平台和店铺类型匹配（顺带修复一个平台过滤缺失）。
   - 共享规则包按平台拆分。
   - 插件同时启用多个平台的适配器，按平台、按登录范围分别处理。
   - 看板增加平台筛选和标识，体检与推送文案去掉写死的「拼多多」。
2. **淘宝适配器与口径**：淘宝版 M0 实测后实现，内容是插件的淘宝适配器、淘宝报表规则、淘宝和天猫的默认费率与账单映射。

## Technical Context

**Language/Version**: TypeScript（严格模式），Node 24；插件 Chrome/Edge ≥ 116（MV3）

**Primary Dependencies**: 沿用现有：Next.js 16、Prisma 7、BullMQ、zod 4、decimal.js、WXT 0.21、React 19。不引入新依赖

**Storage**: PostgreSQL（三处 schema 变更：Store.shopType、Order.lineNo、FeeRule.shopType，另有 IngestBatch、ExtensionErrorReport 的小改动）；对象存储不变

**Testing**: Vitest（server unit/golden/integration、web、extension、platform-rules）；Playwright（web e2e、插件 e2e）。插件新增淘宝测试适配器和模拟淘宝后台，用于在没有真实店铺时验证多平台

**Target Platform**: 香港 VPS（服务端）；Chrome、Edge、紫鸟、AdsPower（插件）

**Project Type**: pnpm monorepo：server、web、extension、packages/platform-rules

**Performance Goals**: 看板平台筛选切换后 2 秒内出结果（SC-006）；多平台同时同步时，单平台的同步成功率不下降（SC-002）

**Constraints**:
- 拼多多的行为和口径在通用化期间不变，现有测试全部照过
- 淘宝细节不能凭猜测实现（宪章原则 VI）
- 不申请访问所有网站的权限
- 不碰生意参谋的市场、行业、竞品数据

**Scale/Scope**: 每个租户 1–20 家店，可以混合平台；每个浏览器环境每个平台同时登录一家店

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 淘宝适配器只读，允许调用清单逐条登记，生意参谋只允许本店页面（FR-012）；买家信息沿用本地剥离 + 双重检测，并新增打码形式的识别（research R4）；风控不绕过（R9） | ✅ |
| II 多租户隔离 | 店铺绑定、转移沿用 001 规则；平台店铺 ID 按 `(platform, platformStoreId)` 唯一；上传核对平台与绑定一致（FR-019）；费率覆盖查询补上平台条件，避免一个平台的配置影响另一个平台（R6）；配额按租户，不区分平台 | ✅ |
| III 精度与口径可追溯 | 利润状态机、Decimal、原始文件保存不变；子订单分摊用最大余数法保证合计相等（R5）；淘宝默认值都带 `calibrated: false` 和【M0 校准】，不对卖家表述为已校准 | ✅ |
| IV 解析防改版 | 报表规格按平台注册，缺字段抛可读错误；告警、错误上报都带平台（A6） | ✅ |
| V 适配器可扩展 | 新建服务端平台注册表，把现在散在各处的拼多多差异收拢，业务代码不出现按平台的 if-else（R2）；插件适配器按平台注册（R7） | ✅ |
| VI 阶段门控与范围克制 | 淘宝适配器、列名、口径全部等淘宝版 M0（R12）；通用化不依赖淘宝实测和拼多多 M0，但属于 PRD 路线图第三阶段，排期由用户决定；不做抖店、跨境、开放平台 API | ✅（排期待用户决定） |

**Post-Design 复核**：
- 平台注册表是新的抽象层，理由见 Complexity Tracking。
- 订单行和费率覆盖的 schema 变更只加字段、放宽唯一键，拼多多的已有数据用默认值迁移，不需要重算。

复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/009-taobao-platform/
├── plan.md
├── research.md          # R1–R12，标【M0】的项等淘宝版 M0
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── api-changes.md
│   ├── platform-adapter-changes.md
│   └── platform-rules.md
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
packages/platform-rules/              # 原 packages/pdd-rules：通用 PII + rules/pdd、rules/taobao
server/
├── prisma/                           # Store.shopType、Order.lineNo、FeeRule.shopType、IngestBatch、ExtensionErrorReport
├── src/platforms/                    # 新增：平台注册表（index、pdd、taobao）
├── src/adapters/pdd/                 # 不动，由 platforms/pdd 组装
├── src/adapters/taobao/              # 新增【M0】：fee-defaults、bill-type-map、refund-type-map、order-status-map、reports/*
├── src/tenancy/store.ts              # 绑定、转移支持平台注册表 + shopType
├── src/ingest/                       # registry 键加平台；upload / promo-realtime / collect-errors / extension-config 按平台校验
├── src/profit/                       # platforms.ts 改为走注册表；inputs.repo 从绑定取平台与类型、覆盖查询加平台；订单行分摊
├── src/dashboard/                    # platform 筛选、platformLabel、feeLabel
└── src/diagnosis/、src/push/         # 文案去掉写死的平台名
web/
├── app/(app)/settings/stores、components/dashboard/FilterBar.tsx  # 平台标识与筛选
├── app/(admin)/admin                 # 店铺转移选择平台
└── lib/dashboard/labels.ts           # 标签改为来自服务端的 feeLabel / planType 显示名
extension/
├── src/core/adapter.ts               # 多适配器注册、loginScope、RISK_CONTROL
├── src/core/{sync-runner,scheduler,controller,binding,status,realtime,pauses}.ts
├── src/adapters/mock-taobao/         # 新增：淘宝测试适配器（只在 dev/e2e 构建）
├── src/adapters/taobao/              # 新增【M0】
└── tests/mock-taobao/                # 新增：模拟淘宝后台（含阿里妈妈独立登录、风控开关）
```

**Structure Decision**: 沿用现有 monorepo，不新增包（规则包只改名）。服务端新增 `platforms/` 目录作为唯一的平台差异入口。

**跨功能影响**（同步到各功能的文档，tasks 中逐项列出）：

| 功能 | 影响 |
|---|---|
| 001 | Store.shopType；绑定、转移请求体和店铺列表；data-model 与 http-api |
| 002 | 适配器接口、多平台同时采集、错误上报带平台；contracts 与 data-model |
| 003 | 报表规格按平台注册；子类、计划类型按平台校验；Order.lineNo；ExtensionErrorReport.platform；disabledKinds 格式 |
| 005 | 利润口径按平台 + 店铺类型；费率覆盖查询修复；FeeRule.shopType；订单行分摊 |
| 006 | 平台筛选、平台标识、费用项名称、订单追溯显示多行 |
| 007 | 文案与提示词；报告小节标出平台 |

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| 新增服务端平台注册表（`server/src/platforms/`） | 拼多多的差异现在散在多个地方：子类、计划类型、利润口径、标签、报表注册。加第二个平台时每处都要改，而且容易在业务代码里写出按平台的 if-else（违反原则 V） | 每处各自加一个 Map：改动少，但差异仍然分散，以后接抖店还要再找一遍 |
