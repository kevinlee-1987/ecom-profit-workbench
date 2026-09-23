# Implementation Plan: 报表上传与解析入库

**Branch**: `003-report-ingest` | **Date**: 2026-09-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/003-report-ingest/spec.md`

## Summary

接收插件上传的拼多多四类报表，先做个人信息检查和店铺一致性检查，通过后把原始文件保存到对象存储（按租户和店铺隔离，保存 13 个月），
再解析、校验并原子写入订单、账单流水、推广日数据、商品日数据，最后发出 `ingest.completed` 供 005 计算利润。

技术方案概述：
- 插件经 `web` 的 Route Handler 上传，文件先落到本地 incoming 目录，整个处理流程在 BullMQ worker 中执行
- 解析引擎与平台无关，每类报表的规格由拼多多适配器中的 ReportSpec 声明
- 记录级按「导出时间较新者为准」upsert，保证上传顺序不影响结果
- 规则修正后可以从原始文件按导出时间顺序重新解析

## Technical Context

**Language/Version**: TypeScript（严格模式），Node.js 22 LTS（与 005 一致）

**Primary Dependencies**: Next.js Route Handler（web）、BullMQ、Prisma、zod、decimal.js、`@aws-sdk/client-s3`、CSV 流式解析库、iconv（GBK）、XLSX 流式读取库（具体库在 M1 开工时用 Context7 核对后锁定）

**Storage**: PostgreSQL（批次、错误、结构化记录）；S3 兼容对象存储保存原始文件（COS 香港，已确认，research R1）；VPS 本地共享卷 `/data/incoming`（临时文件）

**Testing**: Vitest。引擎单元测试；M0 样本核对测试（没有样本时跳过）；集成测试使用 docker compose 起 Postgres、Redis、MinIO

**Target Platform**: 香港 VPS（Docker + PM2），web 和 worker 部署在同一台主机

**Project Type**: Web 服务（在 005 建立的 pnpm workspace 中新增 `web` 骨架和 `server/src/ingest`）

**Performance Goals**: 1 万行以内的文件 95% 在 2 分钟内完成入库（SC-001）；单店 90 天重新解析 ≤ 15 分钟（SC-006）

**Constraints**: 单文件 ≤ 50 MB；个人信息检查完成前不写入对象存储；每份报表原子入库；日志中不记录单元格内容

**Scale/Scope**: MVP 期间 5–50 个租户，每店每天约 4–10 次上传，单个文件一般在 1 万行以内

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 服务端双层检测个人信息，命中即整份拒收、不保存（R5）；检查完成前文件只在本地 incoming 临时存放，终态立即删除，残留最多 24 小时（R2）；日志和错误详情不记录单元格原文；报表店铺必须与绑定店铺一致（FR-005）；只接收卖家自有店铺的四类报表 | ✅ |
| II 多租户隔离 | 所有表都有 tenantId；对象存储路径为 `tenants/{t}/stores/{s}/raw/`；raw SQL 仓储强制传 TenantScope 且 SQL 必须带 tenant 条件，并有负向测试（R7）；上传前校验配额（R11）；运营的重新解析接口不接收 tenantId，由服务端按 storeId 反查；运营方重新解析不计配额（见 Complexity Tracking） | ⚠️ 有理由的偏离 |
| III 精度与可追溯 | 金额按精确十进制解析；原始文件保存 13 个月；每条记录带 sourceBatchId 和 ruleVersion；可以从原始文件重新解析（R9） | ✅ |
| IV 解析防改版 | 缺必需列时整份失败并列出列名；行级错误可以查看，超过 1% 时整份失败；未知列、未识别的枚举值都会告警；不静默填默认值 | ✅ |
| V 适配器 | ReportSpec、个人信息规则、状态映射都放在 `adapters/pdd/`；引擎与平台无关 | ✅ |
| VI 阶段门控 | 只产出设计文档；实现要等 M0 判断点通过 | ✅（执行受阻于 M0，属预期） |

**Post-Design 复核**：设计过程中自查修正了三处：
1. 运营接口原先让请求带 tenantId，违反原则 II，已改为按 storeId 反查。
2. 「无法读取」的文件原先会保存，但无法确认其中不含个人信息，违反原则 I，已在 spec 阶段改为不保存。
3. 「格式不符」的文件原先不保存，导致规则修正后无法重新解析，已改为通过个人信息检查后即保存。

复核后只剩一项有理由的偏离（运营方重新解析不计配额），见 Complexity Tracking。

## Project Structure

### Documentation (this feature)

```text
specs/003-report-ingest/
├── plan.md
├── research.md          # R1–R13
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── http-api.md          # 上传、批次、状态、运营重新解析
│   ├── events-and-jobs.md   # ingest.completed / rebuild.requested / 内部任务
│   └── report-spec.md       # ReportSpec 与解析引擎接口
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks 生成
```

### Source Code (repository root)

```text
server/
├── prisma/schema.prisma            # 新增 IngestBatch, IngestRowError, SyncStatus,
│                                   #   Order, BillFlow, PromoDaily, ProductDaily
├── src/
│   ├── shared/
│   │   ├── storage.ts              # S3 兼容客户端封装；路径生成器强制使用 tenants/{t}/stores/{s}/raw/ 前缀
│   │   └── incoming.ts             # 本地 incoming 目录的读写与清理
│   ├── adapters/pdd/
│   │   ├── reports/                # order.ts, bill.ts, promo.ts, product.ts（ReportSpec）
│   │   ├── pii-rules.ts
│   │   ├── order-status-map.ts
│   │   ├── refund-type-map.ts      # 与 005 共用
│   │   └── bill-type-map.ts        # 与 005 共用
│   └── ingest/
│       ├── core/                   # detectHeader, scanPii, parseRows, decide, parseMoney, readers(csv/xlsx)
│       ├── repo/                   # batch.repo.ts, *.sql.ts（raw upsert，第一个参数为 TenantScope）
│       ├── services/               # upload.service.ts, status.service.ts, reparse.service.ts, seller-message.ts
│       └── jobs/                   # process.ts, reparse.ts, purge.ts, sweep-incoming.ts, outbox.ts
└── tests/
    ├── fixtures/ingest/            # 合成报表（CSV/GBK/XLSX、缺列、含个人信息等）
    ├── unit/ingest/
    ├── golden/ingest.test.ts
    └── integration/ingest/
web/
├── package.json, next.config.ts
└── app/api/
    ├── ingest/uploads/route.ts
    ├── ingest/batches/[batchId]/route.ts
    ├── ingest/batches/[batchId]/errors/route.ts
    ├── ingest/status/route.ts
    └── admin/ingest/reparse/route.ts
```

**Structure Decision**: 沿用 005 的 pnpm workspace（R1）。003 新增 `server/src/ingest` 和 `web/` 的 API 骨架（research R13）。
`shared/storage.ts` 是对象存储的唯一入口，其他代码不直接拼存储路径。

**跨功能影响**（已于 2026-09-23 同步到 005 的 data-model、research、plan 和 tasks）：
- 005 data-model A1 需要增加 `categoryId?`，供 FeeRule 按类目覆盖使用；本 plan 的 Order 已包含这个字段。
- 005 的 `refund-type-map.ts` 和 `bill-type-map.ts` 由 003 先实现、005 复用：003 的实现顺序排在 005 的接入段之前，
  这两个文件放在 003 的任务中，005 的 T065、T055 改为「复用并补测试」。
- 005 research R1 中「Route Handler 在 006 实现」改为「web 骨架由 003 建立」。

## Complexity Tracking

| 偏离 | 为什么需要 | 为什么不用更简单的做法 |
|---|---|---|
| 运营方发起的重新解析，以及它触发的利润重建，不校验租户配额（宪章原则 II 写的是「重算 MUST 先校验配额」） | 口径或解析规则修正是运营方的责任，不是租户在消耗资源；如果这时租户配额已用完，修正就无法生效，卖家会一直看到错误的利润 | 「仍然校验租户配额」会让修正被租户配额卡住；「给运营方单独设一份配额」在 MVP 阶段没有意义。改为每次都写审计日志（T057），并建议宪章做一次 PATCH 澄清：配额针对租户发起的动作 |
