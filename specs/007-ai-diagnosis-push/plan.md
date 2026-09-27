# Implementation Plan: AI 体检与企业微信推送

**Branch**: `007-ai-diagnosis-push` | **Date**: 2026-09-27 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/007-ai-diagnosis-push/spec.md`

## Summary

一键 AI 体检：用 006 的只读查询层取数，按固定清单由纯函数规则得出结论和严重程度；
大模型只负责把代号化的结论写成报告，报告中的数字一律用占位符、由系统填入，再按六条规则校验，不合格重写一次、仍不合格改用模板。
体检走 BullMQ 队列，同一租户同时只有一个任务；手动体检「发起前检查额度、成功生成报告后才扣次数」，每周自动体检单独限额。
企业微信推送：租户配置一个群机器人（地址加密保存、只显示脱敏形式），体检报告、每日 9 点经营摘要、每周一自动体检、系统通知
统一写入推送记录后经同一条发送管道（去重、限流、重试）；运营告警通过 `shared/alert.ts` 的新出口推送到运营群。

## Technical Context

**Language/Version**: TypeScript（严格模式，`noUncheckedIndexedAccess`），Node.js 22 LTS（沿用 005 R14）

**Primary Dependencies**: Prisma、BullMQ（队列与 repeatable 定时任务）、zod、decimal.js；模型调用用 `fetch` 调 OpenAI 兼容接口（research R5），不引入 SDK；Next.js Route Handler 与页面

**Storage**: PostgreSQL 新增 4 张表：DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice（data-model）；Redis（队列、推送限流计数）

**Testing**: Vitest；`FakeLlmProvider` 与本地 mock 企业微信服务用于集成测试；泄露扫描测试（SC-006、research R4）

**Target Platform**: 香港 VPS（Docker + PM2），worker 与 web 分进程；模型默认 DeepSeek、备用通义千问（香港可访问的端点开工时核对）

**Project Type**: Web 服务（`server` 包中的 diagnosis、push 模块 + `web` 页面与接口）

**Performance Goals**: 95% 的体检 1 分钟内完成（SC-001，预算见 contracts/llm.md 第 5 节）；报告完成后 1 分钟内推送（SC-004）；同步超时提醒 10 分钟内送达（SC-005）；运营告警 5 分钟内送达（SC-007）

**Constraints**: 不写平台后台；报告数字只能来自清单 Fact；发给模型的内容不含真实名称；Webhook 完整地址不出现在任何响应和日志中；消息 ≤ 4,096 字节、每个机器人每分钟 ≤ 20 条

**Scale/Scope**: MVP 5–50 个租户；每周一 9:00 最多 50 次自动体检（worker 并发 3，约 10 分钟内完成）；5 个页面 / 组件入口、8 个接口

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 体检只读 006 查询层（本租户自有店铺数据），不涉及买家信息；模型只拿到代号化的数值，发送前扫描真实名称（R4）；报告校验拦截「已为你调整」等写操作表述（contracts/llm.md 规则 5），系统没有任何写平台后台的接口；不汇总分发多用户数据 | ✅ |
| II 多租户隔离 | 新表都有 tenantId 并受 Prisma 守卫约束；任务 payload 的 tenantId 由服务端写入、worker 再校验；接口沿用 006 的鉴权与 404 规则，并有负向测试（contracts/http-api.md 第 3 节）；**体检是耗资源动作**：手动体检先预检配额，每周自动体检先校验 `autoDiagnosisPerWeek` 配额（R6）；推送不消耗计算资源，按每机器人频率限流 | ✅ |
| III 钱的精度与口径可追溯 | 清单只用 Decimal 比较；报告中的数字全部由系统用 005 的格式化函数填入，模型不写数字、不做计算（R3）；每份报告保存 Findings 快照，点击数字可追溯到依据数据；每日摘要复用 006 查询服务，与看板同口径 | ✅ |
| IV 报表解析防改版 | 不解析平台报表；模型输出按 JSON Schema 校验，不合格不采用（与「先校验字段」同一思路）；运营告警推送让报表改版能被第一时间发现（US5） | ✅ |
| V 平台适配器可扩展 | 清单基于 005/006 的平台无关实体（FeeKind、Verdict、报表 kind）；模型接入是可插拔的 Provider 接口，新增模型只加配置 | ✅ |
| VI 阶段门控 | 只产出设计文档；没有引入新基础设施（沿用 BullMQ、Redis、PostgreSQL），模型服务是 CLAUDE.md 已确认的外部依赖 | ✅（执行受阻于 M0，属预期） |

**Post-Design 复核**（Phase 1 之后）：
- 初稿让每周自动体检「不校验任何配额」，违反原则 II（消耗资源的动作必须先校验配额，运营方修正口径的操作才豁免）；改为单独的 `autoDiagnosisPerWeek` 额度（R6，spec FR-011a 已写明）。
- 初稿让模型在报告中直接写数字、事后比对，无法保证原则 III 的「可追溯」；改为占位符方案（R3）。
- 复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/007-ai-diagnosis-push/
├── plan.md
├── research.md            # R1–R16
├── data-model.md          # 4 张表、Finding / Fact / Report 结构、校验规则、跨功能影响
├── quickstart.md
├── contracts/
│   ├── checks.md          # 清单项、阈值默认值、模板句式
│   ├── llm.md             # Provider 接口、发送内容、输出 Schema、六条校验规则、时间预算
│   ├── http-api.md        # 体检与推送设置接口、负向测试清单
│   └── push-and-jobs.md   # 队列、定时任务、消息模板、截断规则
├── checklists/requirements.md
└── tasks.md               # /speckit-tasks 生成
```

### Source Code (repository root)

```text
server/
├── prisma/schema.prisma              # 007 新增 DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice
├── src/
│   ├── shared/secret-box.ts          # AES-256-GCM（R10）
│   ├── diagnosis/
│   │   ├── checks/                   # 每个清单项一个纯函数（contracts/checks.md）
│   │   ├── thresholds.ts
│   │   ├── gather.ts                 # 调 006 查询层取数，一个 RunSnapshot
│   │   ├── alias.ts                  # 代号生成、还原、泄露扫描（R4）
│   │   ├── llm/                      # provider.ts、openai-compatible.ts、fake.ts、prompt.ts
│   │   ├── report/                   # validate.ts（六条规则）、render.ts（占位符替换）、template.ts（R7）
│   │   ├── intent.ts                 # 体检意图识别（R9）
│   │   ├── repo/                     # DiagnosisRun
│   │   ├── services/                 # run.service（发起、配额预检）、history.service
│   │   └── jobs/                     # diagnosis.run、weekly-fanout、retention、purge-handler
│   └── push/
│       ├── webhook.ts                # 地址校验、脱敏、发送（errcode 处理）
│       ├── templates/                # REPORT、DAILY、NOTICE_*、TEST、运营告警；截断（contracts/push-and-jobs.md）
│       ├── repo/                     # PushConfig、PushMessage、SyncStaleNotice
│       ├── services/                 # config.service、enqueue.service（按开关与去重写 PushMessage）
│       ├── jobs/                     # push.send、daily-fanout、sync-stale-scan、事件订阅
│       └── ops-sink.ts               # 挂到 shared/alert.ts 的运营群出口（R12）
└── tests/
    ├── fixtures/diagnosis/
    ├── mocks/wecom.ts
    ├── unit/{diagnosis,push}/
    └── integration/{diagnosis,push}/
web/
├── app/
│   ├── (app)/diagnosis/              # 历史列表、报告详情
│   ├── (app)/settings/push/          # 推送设置
│   └── api/{diagnosis,push}/**
└── components/diagnosis/             # DiagnoseEntry（放入 006 看板布局插槽）、ReportView、FactChip
```

**Structure Decision**: 沿用 `server` + `web` 两包结构；diagnosis 与 push 分成两个模块，体检不依赖推送，可以先交付 US1。

## 跨功能影响（本 plan 已同步修改文档，对应任务在各功能 tasks 中列为配套任务）

| 功能 | 修改 | 依据 |
|---|---|---|
| 001 | QuotaChecker：`checkAiDiagnosis` 拆为 `peekAiDiagnosis` + `consumeAiDiagnosis`，新增 `checkAutoDiagnosis`；Plan 额度新增 `autoDiagnosisPerWeek`（所有套餐默认 1）；permissions.md 新增 `push.configure`、`push.read`、`aiDiagnosis.read`；PurgeAck module 新增 `diagnosis` | R6、R13、R14 |
| 005 | `shared/alert.ts`（T075）提供出口注册接口，供 007 挂载运营群出口 | R12 |
| 006 | `access.ts` 新增 `systemDashboardScope(tenantId, storeIds?)`；contracts/pages.md 的看板布局增加体检入口插槽 | R2、R15 |

**依赖顺序**：清单纯函数、代号、报告校验、模板、意图识别、Webhook 校验与消息模板都可以最先完成并测试；
取数依赖 006 查询层；配额依赖 001（之前用替身）；页面依赖 006 的看板布局。

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
