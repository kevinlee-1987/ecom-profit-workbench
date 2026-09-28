---
description: "Task list for 003-report-ingest"
---

# Tasks: 报表上传与解析入库

**Input**: Design documents from `/specs/003-report-ingest/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 I（个人信息拒收）、II（跨租户负向测试）、IV（报表改版要能被发现）都要求可验证；
每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：M0 前可以执行入库管道、存储、结构化表、状态接口等不依赖真实报表的任务；**不执行**拼多多各类报表的 ReportSpec（T033、T044、T045、T049）和 `packages/pdd-rules` 中的列名别名（T018 只建包和接口，COLUMNS 留空并标注【M0 确认】），测试用 T028 的仅供测试的 ReportSpec。状态映射和账单类型映射（T032、T042）可以先放占位值，但必须标注【M0 校准】。

**前置依赖（来自 005）**：
- 005 T001–T005：monorepo、server 包、测试配置
- 005 T006：`shared/decimal.ts`
- 005 T013：`shared/tenant/`
- 005 T019：店铺锁
- 005 T020：任务 guard
- 005 T021：`worker.ts`

这几项是 003 的地基，按实现顺序排在 003 之前。

**反向依赖（005 复用本文件的产出）**：
- 005 T055 复用 T042（bill-type-map）
- 005 T065 复用 T032（refund-type-map）
- 005 T073 复用 T008（QuotaChecker）
- 005 T075 在 T009（alert）的基础上扩展

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: US1–US6，与 spec.md 对应

---

## Phase 1: Setup

- [X] T001 在 `server/package.json` 中加入依赖：`@aws-sdk/client-s3`、CSV 流式解析库、`iconv-lite`、XLSX 流式读取库。版本先用 Context7 核对当时最新的稳定版再锁定（005 research R14）
- [X] T002 创建 `web/` 的 Next.js 骨架，只放 API，不放页面（research R13）：`web/package.json`（依赖 workspace 中的 `server` 包）、`web/next.config.ts`、`web/tsconfig.json`（`strict: true`）
- [X] T003 [P] 在 `server/docker-compose.test.yml` 中增加 minio 服务，并加一个初始化步骤创建测试 bucket；在 `server/.env.example` 中加入 `S3_ENDPOINT`、`S3_BUCKET`、`S3_REGION=ap-hongkong`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`、`INCOMING_DIR=/data/incoming`、`MAX_UPLOAD_MB=50`、`UPLOAD_RATE_PER_HOUR=60`
- [X] T004 [P] 在 `server/vitest.config.ts` 的三个 project 中分别加入 `tests/unit/ingest/**`、`tests/unit/adapters/pdd/**`、`tests/golden/ingest.test.ts`、`tests/integration/ingest/**`

---

## Phase 2: Foundational（上传管道和解析引擎，各故事都依赖）

**Purpose**: 做出一条完整、安全的上传管道：鉴权 → 定位表头 → 个人信息检查 → 店铺核对 → 保存原始文件 → 缺列判断 → 解析 → 原子入库 → 发出事件。
各类报表的「写入器」由各故事分别注册。个人信息检查放在这里而不是 US5，是因为从第一份上传开始就必须拦截个人信息（宪章原则 I）。

### 基础设施

- [X] T005 [P] 实现 `server/src/shared/storage.ts`，它是对象存储的唯一入口：
  - S3 客户端的 endpoint 和 region 走配置
  - `rawKey(scope, storeId, kind, batchId, ext, date)` 生成 `tenants/{tenantId}/stores/{storeId}/raw/{kind}/{yyyy-mm}/{batchId}.{ext}`
  - `putRaw`、`getRawStream`、`deleteRaw`、`deleteStorePrefix` 的第一个参数都是 TenantScope，并且校验 key 前缀属于这个租户，不属于就抛错
- [X] T006 [P] 编写 `server/tests/unit/shared/storage.test.ts`：key 格式正确；传入其他租户的 key 时抛错
- [X] T007 [P] 实现 `server/src/shared/incoming.ts`：路径为 `{INCOMING_DIR}/{tenantId}/{storeId}/{batchId}`；提供流式写入（同时计算 sha256）、读取、删除，以及 `listOlderThan(hours)`
- [X] T008 [P] 实现 `server/src/shared/quota.ts`：
  - `QuotaChecker` 接口：`checkUpload(scope, storeId, kind)`、`checkRebuild(scope, storeId)`
  - `AllowAllQuotaChecker` 替身
  - `assertNoStubsInProduction()`：`NODE_ENV=production` 时如果检测到替身，直接抛错（research R11）
- [X] T009 [P] 实现 `server/src/shared/alert.ts`：`alert({code, tenantId, storeId, kind, details})` 写结构化日志；用 Redis 键 `alert:{code}:{storeId}:{kind}` 做合并，30 分钟内同一个键只发一次，重复次数累加（research R12）
- [X] T010 在 `server/prisma/schema.prisma` 中新增 IngestBatch（字段与 data-model §1 一致，包括 `eventEmittedAt`）、IngestRowError、SyncStatus，以及以下枚举：
  - IngestKind：`ORDER, BILL, PROMO, PRODUCT`
  - IngestStatus：`RECEIVED, SCANNING, PARSING, SUCCEEDED, PARTIAL, FORMAT_MISMATCH, REJECTED_PII, REJECTED_STORE_MISMATCH, UNREADABLE, FAILED, DUPLICATE, REJECTED_QUOTA`
  - TriggeredBy：`PLUGIN, REPARSE`

  执行 `prisma migrate dev --name ingest_base`，并在迁移 SQL 中手写部分唯一索引「(tenantId, storeId, kind, fileSha256) WHERE status IN ('SUCCEEDED','PARTIAL') AND triggeredBy = 'PLUGIN'」
- [X] T011 实现 `server/src/ingest/repo/batch.repo.ts`，所有函数的第一个参数都是 TenantScope：
  - `create`
  - `transition(from, to)`：按 data-model 中的状态机校验，非法迁移抛错
  - `findDuplicate`
  - `recordErrors`：一个批次最多保存 1,000 条，超出部分只计数
  - `upsertSyncStatus`
  - `markEventEmitted`

### 解析引擎（纯函数，接口见 contracts/report-spec.md）

- [X] T012 [P] 在 `server/src/ingest/core/types.ts` 中定义 ReportKind、ColumnDef、ReportSpec、PiiRules、ParsedRowError 类型，与 contracts/report-spec.md 完全一致
- [X] T013 [P] 实现 `server/src/ingest/core/money.ts` 的 `parseMoney`：去掉千分位和「元」，`(12.30)` 视为 `-12.30`，全角数字转半角，结果用 Decimal 表示；无法精确解析时抛错，不能返回 0。同时编写 `server/tests/unit/ingest/money.test.ts`，覆盖不变量 4
- [X] T014 [P] 实现 `server/src/ingest/core/readers.ts`：CSV 流式读取，按 BOM 和 GBK 探测识别编码；XLSX 流式读取第一个工作表；统一输出 `AsyncIterable<string[]>`；读不了时抛 `UnreadableFileError`。同时准备 fixtures `server/tests/fixtures/ingest/{utf8-bom.csv, gbk.csv, preamble.csv, sample.xlsx, corrupt.xlsx}`，并编写 `server/tests/unit/ingest/readers.test.ts`
- [X] T015 [P] 实现 `server/src/ingest/core/header.ts` 的 `detectHeader`：在前 20 行中选命中必需列最多、且命中数 ≥ 必需列数一半的那一行作为表头，都达不到时返回 `{found: false}`；比较列名前先去掉首尾空格、统一全角括号；返回 missing 和 unknown。同时编写 `server/tests/unit/ingest/header.test.ts`，覆盖不变量 1
- [X] T016 [P] 实现 `server/src/ingest/core/decide.ts` 的 `decide(total, errorCount)`，规则为「> 0.01 → FORMAT_MISMATCH，≤ 0.01 且 > 0 → PARTIAL，0 → SUCCEEDED」。同时编写 `server/tests/unit/ingest/decide.test.ts`，覆盖不变量 3
- [X] T017 实现 `server/src/ingest/core/parse-rows.ts` 的 `parseRows`，依赖 T012、T013：用 spec.rowSchema 逐行校验，错误记为 `{rowNumber, field, rawValue（截断到 200 字符）, reason}`，不填任何默认值。同时编写 `server/tests/unit/ingest/parse-rows.test.ts`，覆盖不变量 5，并验证空值和不合法值会进入 errors
- [X] T018 [P] 创建共享规则包 `packages/pdd-rules`（接口见 002 contracts/pdd-rules.md），并在 `pnpm-workspace.yaml` 中加入 `packages/*`。四类报表的列名别名（COLUMNS）也放在这个包里，T033、T044、T045、T049 的 ReportSpec 都从这里导入列名，不在 server 中另写一份。个人信息规则写在 `packages/pdd-rules/src/pii.ts`（research R5；002 research R6）：
  - bannedHeaders：收货人、收件人、买家姓名、手机、电话、联系方式、收货地址、详细地址
  - contentPatterns：手机号 `(?<!\d)1[3-9]\d{9}(?!\d)`、脱敏手机号 `1[3-9]\d\*{4}\d{4}`，以及「省/市 + 区/县 + 路/街/号/弄/村」的地址规则
- [X] T019 在 `packages/pdd-rules/src/pii.ts` 中实现 `scanPii`（插件的自检也调用它），依赖 T018：同时检查列名和内容，跳过 `isId` 列，返回结果中只包含命中的列名和规则名。`server/src/ingest/core/pii.ts` 只负责把流式读取的行交给它，不自己实现检测逻辑。测试放在 `packages/pdd-rules/tests/pii.test.ts`，覆盖不变量 2，并包括脱敏手机号、地址，以及订单号、SKU ID 不误报的用例

### 管道与接口

- [X] T020 [P] 实现 `server/src/ingest/services/seller-message.ts`：按 contracts/http-api.md 的对照表，把 `PII_DETECTED`、`STORE_MISMATCH`、`MISSING_COLUMNS`、`ROW_ERROR_RATE`、`UNREADABLE`、`INTERNAL` 以及成功、部分成功转成卖家能看懂的文案，文案中带报表中文名
- [X] T021 实现 `server/src/ingest/services/upload.service.ts`（contracts/http-api.md 中的 POST uploads）：
  - 用 zod 校验字段
  - storeId 不属于当前租户 → 404
  - platformStoreId 与绑定的平台店铺不一致 → 409；通过 `StoreBindingLookup` 接口查询，001/002 实现前用替身
  - 配额不足 → 429，同时创建一条 REJECTED_QUOTA 批次记录（不保存文件）并更新 SyncStatus，让页面能看到「被拒收」
  - 文件超过 MAX_UPLOAD_MB → 413
  - 以流式方式写入 incoming，同时计算 sha256
  - 与已成功批次重复 → 200 DUPLICATE，并删除 incoming 文件
  - 否则创建 RECEIVED 批次，入队 `ingest.process`，返回 202
- [X] T022 实现 `web/app/api/ingest/uploads/route.ts`：通过 `SessionResolver` 接口从会话得到 TenantScope（001 实现前用替身，替身同样受 `assertNoStubsInProduction` 约束）；以流式方式读取 multipart，不整份缓冲；错误统一返回 `{error:{code,message}}`；在 `web/instrumentation.ts` 的 `register()` 中调用 `assertNoStubsInProduction()`，生产环境一旦发现替身，web 直接启动失败
- [X] T023 实现 `server/src/ingest/jobs/queue.ts`：
  - 创建队列 `ingest`
  - 用 zod 定义 contracts/events-and-jobs.md 中四个任务的 payload，并按其中的格式生成 jobId
  - 失败策略：数据类问题直接进入终态，不重试；系统错误指数退避重试 3 次，之后记为 FAILED 并告警
- [X] T024 实现 `server/src/ingest/jobs/process.ts` 和 `server/src/ingest/jobs/writers.ts`，依赖 T005–T023。`writers.ts` 是按 kind 注册的写入器表，各故事分别注册自己的写入器。process 按以下顺序执行：
  1. 005 的 guard 校验店铺归属，批次进入 SCANNING
  2. 读取文件，无法读取 → UNREADABLE，删除 incoming，不保存原始文件；同一店铺、同一类报表存在 `reparsing` 标记时延迟 30–60 秒重试
  3. `detectHeader` 定位表头（只读取，不保存任何内容）
  4. `scanPii`：用第 3 步的表头识别编号列；找不到表头时，前 20 行全部参与列名黑名单检查，所有列都做内容检测。命中 → REJECTED_PII，删除 incoming 并告警
  5. 报表中有店铺标识且与绑定店铺不一致 → REJECTED_STORE_MISMATCH，删除 incoming
  6. `putRaw` 保存原始文件
  7. 找不到表头，或 `missing` 不为空 → FORMAT_MISMATCH，记录缺失列和未知列，并告警
  8. `parseRows` → `decide`
  9. 在**一个事务**中完成：调用 `writers[kind]`、写入行错误、更新批次状态和 SyncStatus
  10. 发出 `ingest.completed`，并设置 eventEmittedAt
  11. 删除 incoming 文件

  日志只包含 `{job, tenantId, storeId, batchId, kind, rowCount, errorCount, status, durationMs}`
- [X] T025 实现 `server/src/shared/events.ts`（事件分发机制见 contracts/events-and-jobs.md：`subscribe`、`publish`（fan-out 到各接收方队列）、事件类型与接收方对照表，并编写 `server/tests/unit/shared/events.test.ts` 验证一个事件会投递给所有接收方）；再实现 `server/src/ingest/jobs/outbox.ts`：`emitIngestCompleted` 通过 `publish` 发出，payload 与 005 contracts/jobs.md 一致，dateFrom/dateTo 取实际发生变化的日期范围，没有变化时取 coverage 范围；worker 启动时，对状态为 SUCCEEDED/PARTIAL 但 eventEmittedAt 为空的批次补发
- [X] T026 实现 `server/src/ingest/jobs/sweep-incoming.ts`（每小时删除超过 24 小时的 incoming 文件），并在 `server/src/worker.ts` 中注册 `ingest.process`、`ingest.sweep-incoming` 和 outbox 的启动补发；`worker.ts` 启动时第一步调用 `assertNoStubsInProduction()`
- [X] T027 实现 `server/src/ingest/services/status.service.ts`（依赖 T011、T020），以及三个 Route Handler：`web/app/api/ingest/status/route.ts`、`web/app/api/ingest/batches/[batchId]/route.ts`、`web/app/api/ingest/batches/[batchId]/errors/route.ts`。返回格式与 contracts/http-api.md 一致，包含 sellerMessage；其他租户的店铺或批次返回 404
- [X] T028 编写 `server/tests/integration/ingest/pipeline.test.ts`，使用仅供测试的 ReportSpec（`server/tests/fixtures/ingest/test-spec.ts`），覆盖：
  - 上传返回 202，批次最终为 SUCCEEDED
  - 重复上传返回 DUPLICATE
  - 含个人信息的文件：对象存储和 incoming 目录中都没有残留
  - 无法读取的文件：没有保存原始文件
  - 店铺不一致 → REJECTED_STORE_MISMATCH
  - 注入异常后事务回滚，0 行写入
  - 提交后、发出事件前崩溃，重启后补发事件
  - 空报表（0 行）→ SUCCEEDED，照常发出 `ingest.completed`，日期范围取插件上报的 rangeFrom/rangeTo（FR-018）
  - 配额不足 → 429，有 REJECTED_QUOTA 批次记录，没有保存任何文件（FR-002）
  - 定位表头：缺少部分必需列时仍能定位，并且订单号列不会被误判为手机号（验证第 3、4 步的顺序）
  - 状态接口返回的上次同步时间、结果和 sellerMessage 与批次一致（FR-019）
- [X] T029 编写 `server/tests/integration/ingest/tenant-isolation.test.ts`：
  - 租户 B 读取租户 A 的批次或状态 → 404
  - 伪造 tenantId 的任务执行失败，没有写入任何数据
  - `rawKey` 拒绝其他租户的前缀
  - 各类 raw SQL 写入器用其他租户的 scope 查不到数据（各故事完成后在这里补充用例）

**Checkpoint**: 管道可用，可以开始各类报表的故事

---

## Phase 3: User Story 1 - 订单报表入库 (Priority: P1) 🎯 MVP

**Goal**: 订单报表上传后，订单数据满足 005 data-model A1，并发出 ORDER 类型的完成事件

**Independent Test**: 上传订单样本，检查条数、金额合计、字段和事件（quickstart 3.1–3.3）

- [ ] T030 [P] [US1] 在 `server/tests/fixtures/ingest/pdd/` 中准备合成订单报表：`order-normal.csv`、`order-refund-only.csv`（退款成功，仅退款）、`order-refund-pending.csv`（退款申请中）、`order-refund-revoked.csv`（退款撤销）、`order-older-overlap.csv`（导出时间更早的重叠报表）、`order-missing-cols.csv`
- [ ] T031 [P] [US1] 编写 `server/tests/unit/adapters/pdd/order-spec.test.ts`：
  - 必需列齐全
  - 每行都能映射出 005 A1 的全部字段，categoryId、productName、skuSpec 可以为空
  - refundType 只在退款完成时有值
  - 未识别的退款状态得到 `refundType = null` 且 `refundStatusUnrecognized = true`
- [X] T032 [P] [US1] 实现 `server/src/adapters/pdd/order-status-map.ts` 和 `server/src/adapters/pdd/refund-type-map.ts`（M0 校准）：
  - 退款成功类状态映射为 `BEFORE_SHIP`、`REFUND_ONLY`、`RETURN_REFUND`、`PARTIAL`
  - 申请中、已撤销、已驳回映射为 null
  - 未知状态返回 `{refundType: null, unrecognized: true}`
  - 订单状态：未知状态返回 `unrecognized: true`（写入 `orderStatusUnrecognized` 并告警）；报表中没有收货时间列时，由「已收货 / 已完成」类状态推出 receivedAt（取报表中的状态更新时间，M0 确认），并在记录中标注来源

  005 T065 直接复用这个文件。
  实现说明：003 入库用 `storedRefund()`——未知退款状态存 `refundType = null` 并置 `refundStatusUnrecognized = true`（保留原值待 M0 校准）；005 读取时（T016 inputs.repo）遇到该标记按 `REFUND_ONLY` 处理，与 `mapRefundType()` 的保守口径一致
- [ ] T033 [US1] 实现 `server/src/adapters/pdd/reports/order.ts` 的 ReportSpec，依赖 T032：ruleVersion 为 `pdd.order@2026-09.1`；idColumns 为订单号、商品 ID、SKU ID、商家编码；`bizDateOf` 取下单日；从说明行中提取导出时间。让 T031 通过
- [X] T034 [US1] 在 `server/prisma/schema.prisma` 中新增 Order，字段与 data-model §2 一致：唯一键 (storeId, orderNo)，「quantity int ≥ 1」，只保留省份，带来源字段 `sourceBatchId`、`sourceExportedAt`、`ruleVersion`；包含可选字段 `productName`、`skuSpec`；另建索引 (tenantId, merchantCode, orderedAt)、(storeId, skuId, orderedAt)、(storeId, productId, orderedAt)，供 004 和 005 使用。执行 `prisma migrate dev --name ingest_order`
- [X] T035 [US1] 实现 `server/src/ingest/repo/order.sql.ts` 的 `upsertOrders(scope, rows, batch)`：用 UNNEST 批量写入，`ON CONFLICT (store_id, order_no) DO UPDATE ... WHERE excluded.source_exported_at >= orders.source_exported_at RETURNING biz_date`；所有语句都带 `tenant_id = $1`
- [X] T036 [US1] 在 `server/src/ingest/jobs/writers.ts` 中注册 ORDER 写入器；批次中有 `refundStatusUnrecognized` 的行时，发出 `UNRECOGNIZED_ENUM` 告警
- [X] T037 [US1] 编写 `server/tests/integration/ingest/us1-order.test.ts`：
  - US1-1 到 US1-4
  - SC-005：同一批报表重复上传 5 次、乱序上传重叠报表，最终结果与只上传一次一致
  - 事件的 dateFrom/dateTo 只覆盖实际发生变化的日期
  - 在 T029 中补充订单写入器的跨租户用例

**Checkpoint**: 订单链路可用，005 US1 的接入段可以开始

---

## Phase 4: User Story 2 - 报表格式变化被发现 (Priority: P2)

**Goal**: 缺列、错误行过多、未知列、未识别的枚举值都能被发现：不写入错误数据，给卖家可读的原因，给运营方发告警

**Independent Test**: quickstart 3.4、3.5

- [X] T038 [P] [US2] 编写 `server/tests/unit/ingest/format-mismatch.test.ts`：
  - 缺列时 missing 列表正确
  - 未知列被记录
  - 错误行占 0.5% → PARTIAL，占 2% → FORMAT_MISMATCH
  - 对应的 sellerMessage 中带报表中文名
- [X] T039 [P] [US2] 编写 `server/tests/unit/shared/alert.test.ts`：30 分钟内同一个键只发一次，count 正确累加；不同店铺各自发送
- [X] T040 [US2] 在 `server/src/ingest/jobs/process.ts` 中统一告警：`MISSING_COLUMNS`、`ROW_ERROR_RATE`、`UNKNOWN_COLUMNS`（info 级）、`UNRECOGNIZED_ENUM`；每种情况第一次出现时立即发送（SC-003 要求 10 分钟内）
- [X] T041 [US2] 编写 `server/tests/integration/ingest/us2-format.test.ts`：
  - 缺列 → FORMAT_MISMATCH，0 行写入，原始文件已保存，产生告警
  - 错误行 > 1% → 同样处理
  - 错误行 ≤ 1% → PARTIAL，出错行可以通过 errors 接口查到
  - 未知列 → 正常入库，unknownColumns 中有记录

---

## Phase 5: User Story 3 - 资金明细与推广报表入库 (Priority: P3)

**Goal**: 账单流水满足 005 A2，推广日数据满足 005 A3，并分别发出 BILL、PROMO 事件

**Independent Test**: quickstart 中的账单和推广场景（US3-1 到 US3-3）

- [X] T042 [P] [US3] 实现 `server/src/adapters/pdd/bill-type-map.ts`（M0 校准）：rawType → FeeKind 映射表，以及 `isKnown(rawType)`；未知类型返回 `{feeKind: 'OTHER', unmapped: true}`。同时编写 `server/tests/unit/adapters/pdd/bill-type-map.test.ts`。005 T055 直接复用这个文件
- [ ] T043 [P] [US3] 【M0 后执行：需要真实列名；M0 前用 `tests/fixtures/ingest/test-bill-promo-spec.ts` 的虚构报表】准备 fixtures `server/tests/fixtures/ingest/pdd/`：`bill-fund-detail.csv`、`bill-reconciliation.csv`、`bill-no-order.csv`（没有订单号的店铺级费用）、`bill-unknown-type.csv`、`promo-full-site.csv`、`promo-search.csv`、`promo-scene.csv`、`promo-overlap-newer.csv`
- [ ] T044 [US3] 实现 `server/src/adapters/pdd/reports/bill.ts`，包含 `FUND_DETAIL` 和 `RECONCILIATION` 两个 ReportSpec，依赖 T042：金额「收入为正、扣费为负」，`bizDateOf` 取 occurredAt 所在日，idColumns 包含流水号和订单号。同时编写 `server/tests/unit/adapters/pdd/bill-spec.test.ts`
- [ ] T045 [P] [US3] 实现 `server/src/adapters/pdd/reports/promo.ts`，包含 `FULL_SITE`、`SEARCH`、`SCENE` 三个 ReportSpec，subKind 直接作为 planType，idColumns 为计划 ID 和商品 ID。同时编写 `server/tests/unit/adapters/pdd/promo-spec.test.ts`
- [X] T046 [US3] 在 `server/prisma/schema.prisma` 中新增 BillFlow（唯一键 (storeId, flowNo)，含 `rawTypeUnrecognized`）和 PromoDaily（唯一键 (storeId, planId, productId, bizDate)），都带来源字段。执行 `prisma migrate dev --name ingest_bill_promo`
- [X] T047 [US3] 实现 `server/src/ingest/repo/bill.sql.ts` 和 `server/src/ingest/repo/promo.sql.ts`，写入规则都是「较新者为准」，所有语句都带 tenant 条件；在 `writers.ts` 中注册 BILL 和 PROMO 写入器；批次中有 `rawTypeUnrecognized` 的行时发出告警
- [X] T048 [US3] 编写 `server/tests/integration/ingest/us3-bill-promo.test.ts`：
  - US3-1：逐条金额与原报表一致
  - US3-2：重叠的推广报表取导出时间较新的那份
  - US3-3：没有订单号的流水照常保存
  - 事件 kind 分别为 BILL 和 PROMO
  - 在 T029 中补充账单和推广写入器的跨租户用例

---

## Phase 6: User Story 4 - 商品数据入库 (Priority: P4)

**Goal**: 按「商品—日」保存漏斗指标，供 006 使用

**Independent Test**: 上传商品数据样本，每个商品每天一条记录，重复上传不产生重复

- [ ] T049 [P] [US4] 准备 fixture `server/tests/fixtures/ingest/pdd/product-daily.csv`，实现 `server/src/adapters/pdd/reports/product.ts` 的 ReportSpec（「计数类字段为 int ≥ 0」），并编写 `server/tests/unit/adapters/pdd/product-spec.test.ts`
- [X] T050 [US4] 在 `server/prisma/schema.prisma` 中新增 ProductDaily（唯一键 (storeId, productId, bizDate)），执行 `prisma migrate dev --name ingest_product`；实现 `server/src/ingest/repo/product.sql.ts`，并在 `writers.ts` 中注册 PRODUCT 写入器
- [X] T051 [US4] 编写 `server/tests/integration/ingest/us4-product.test.ts`：US4-1；在 T029 中补充商品写入器的跨租户用例

---

## Phase 7: User Story 5 - 拒收含买家个人信息的上传 (Priority: P5)

**Goal**: 在 Phase 2 的检测能力之上做端到端验证和加固，确保服务端存储和日志中都不会出现个人信息

**Independent Test**: quickstart 3.6

- [X] T052 [P] [US5] 准备 fixtures `server/tests/fixtures/ingest/pii/`：
  - `with-receiver-cols.csv`（收货人、手机号、详细地址列）
  - `phone-in-remark.csv`（备注中有手机号）
  - `masked-phone.csv`（脱敏手机号）
  - `title-with-road.csv`（商品标题中有「路」字但不是地址，用来测误报）
- [X] T053 [US5] 实现 `server/src/ingest/core/safe-log.ts`：给 ingest 用的日志封装，只输出白名单字段，其他字段一律丢弃；把 `process.ts` 中所有日志改为通过它输出
- [X] T054 [US5] 编写 `server/tests/integration/ingest/us5-pii.test.ts`：
  - US5-1、US5-2：被拒收，对象存储和 incoming 目录中都没有文件
  - `failure.details` 中只有列名和规则名
  - 捕获的日志中不出现任何单元格原文
  - 产生告警，sellerMessage 为 PII_DETECTED 的文案
  - `title-with-road.csv` 的检测结果记录下来，作为 M0 调整规则的依据

---

## Phase 8: User Story 6 - 从原始文件重新解析 (Priority: P6)

**Goal**: 规则修正后可以从原始文件重新解析，结果与重新上传同一批文件一致，完成后只发一次重建请求

**Independent Test**: quickstart 3.10

- [X] T055 [P] [US6] 编写 `server/tests/integration/ingest/us6-reparse.test.ts`：
  - 修改一个列名别名并升级 ruleVersion，对 30 天的批次重新解析
  - 其中原本 FORMAT_MISMATCH 的批次在重新解析后成功
  - 结果与重新上传同一批文件一致
  - 只发出 1 条 `rebuild.requested`，没有发出 `ingest.completed`
  - 子批次的 `triggeredBy = REPARSE`，并带 parentBatchId
- [X] T056 [US6] 实现 `server/src/ingest/jobs/reparse.ts`（research R9）：
  - 获取 `lock:ingest:{storeId}:{kind}` 锁，并设置标记 `reparsing:{storeId}:{kind}`，完成或失败时都要清除；`process.ts` 只检查这个标记，不抢锁（research R9）
  - 选出覆盖日期与所选范围**有交集**、状态为 SUCCEEDED、PARTIAL 或 FORMAT_MISMATCH，且 `rawPurgedAt` 为空的批次，按 exportedAt 从早到晚处理
  - 从对象存储流式读取原始文件，为每个批次创建子批次，调用各自的写入器
  - 全部完成后发出 `rebuild.requested {tenantId, storeId, dateFrom, dateTo, reason: "reparse:<kind>:<ruleVersion>"}`
- [X] T057 [US6] 实现 `server/src/ingest/services/reparse.service.ts` 和 `web/app/api/admin/ingest/reparse/route.ts`：
  - body 为 `{storeId, kind, from, to, reason}`，**不接收 tenantId**，由服务端按 storeId 反查租户
  - 运营方鉴权通过 `AdminAuth` 接口；001 实现前，只在 `NODE_ENV !== production` 时接受 ADMIN_TOKEN
  - 在 `server/prisma/schema.prisma` 中新增 AdminAuditLog（`tenantId, operator, storeId, kind, from, to, reason, at`），执行 `prisma migrate dev --name ingest_audit`，每次调用都写一条审计记录
- [X] T058 [P] [US6] 编写 `server/tests/integration/ingest/perf.test.ts`（设置 `RUN_PERF=1` 时才运行）：1 万行上传 ≤ 2 分钟（SC-001）；单店 90 天重新解析 ≤ 15 分钟（SC-006）。2026-09-27 本机实测（测试用订单规格）：1 万行 2.2 秒；90 个批次 × 1,000 行重新解析 21 秒

---

## Phase 9: Polish & Cross-Cutting

- [X] T059 [P] 实现 `server/src/ingest/jobs/purge.ts`（每天删除 coverageTo 早于 13 个月前的原始文件，并设置 rawPurgedAt），以及 `server/src/ingest/services/store-data.service.ts` 的 `deleteStoreRawFiles(scope, storeId)`（由 T070 的 `store.purge` 处理调用 `deleteStorePrefix`，不在解绑时立即删除）；同时编写 `server/tests/integration/ingest/purge.test.ts`
- [X] T060 [P] 实现 `server/tests/golden/ingest.test.ts`：读取 `m0-validation/samples/*/reports/` 和 `report-totals.json`，断言 SC-002（行数和金额合计 100% 一致）；没有样本时打印 `SKIPPED` 并通过
- [X] T061 [P] 编写 `server/src/ingest/README.md`（新增或修改报表规格的步骤、ruleVersion 的升级规则、M0 校准点，并注明：批次上的 eventEmittedAt 是一套独立的 outbox，以后可以迁移到 004 的共享 OutboxEvent 表）和 `docs/deploy.md`（web 与 worker 必须同机并共享 `/data/incoming`；COS 香港 bucket 设为私有；密钥管理；替身必须在上线前替换）
- [X] T062 001/002 落地后，替换 `SessionResolver`、`StoreBindingLookup`、`AllowAllQuotaChecker`、`AdminAuth` 四个替身，并补充对应的集成测试（上线前必须完成）。2026-09-27：由 001 T058 完成——会话解析、店铺绑定、配额用正式实现；运营方鉴权改为运营方会话 + TOTP，开发令牌只在非生产且设置 ADMIN_TOKEN 时启用；`tests/integration/auth/no-stubs.test.ts` 验证生产配置下没有替身
- [X] T063 按 `specs/003-report-ingest/quickstart.md` 的第 1–3 节逐项验证，把结果记录到本文件末尾
- [X] T064 运行 `/code-review high` 和 `/security-review`（本功能涉及上传、个人信息和租户数据），修复发现的问题；如果口径有变化，同步更新 003 的 spec、data-model、research，以及 005 data-model 第 A 节和 `docs/PRD.md`
  - 2026-09-27/28：已由 `/code-review high`（ded7bbb..8171ce8，覆盖本功能全部代码，10 条问题已修复：bf359cb、3e335b4）和按模块并行的安全审查（ded7bbb..3e335b4，采集与成本方向未发现可利用漏洞；全局 2 条已修复：7b97a3e）完成；口径无变化，无需同步文档

---

## Phase 10: 插件配套接口（来自 002 plan 的跨功能影响）

**Goal**: 为 002 插件提供远程配置、实时推广快照、采集错误上报三个接口（002 contracts/server-api.md、002 data-model §B）

**Independent Test**: 用 HTTP 客户端模拟插件调用这三个接口，检查写入结果、校验规则和跨租户隔离

- [X] T065 在 `server/prisma/schema.prisma` 中新增 PromoRealtimeSnapshot（唯一键 (tenantId, storeId, planId, bizDate)，金额为 Decimal）、ExtensionErrorReport 和 SyncRoundSummary（唯一键 (tenantId, roundId)），字段与 002 data-model §B 一致；执行 `prisma migrate dev --name ingest_extension`
- [X] T066 [P] 实现 `server/src/ingest/services/extension-config.service.ts` 和 `web/app/api/extension/config/route.ts`：返回 `{minVersion, disabledKinds, intervals}`，取值来自环境变量 `EXTENSION_MIN_VERSION`、`EXTENSION_DISABLED_KINDS`、`EXTENSION_INTERVALS_JSON`，未设置时使用 002 research R7 的默认值
- [X] T067 实现 `server/src/ingest/services/promo-realtime.service.ts` 和 `web/app/api/ingest/promo-realtime/route.ts`：
  - 用 zod 校验请求体，金额按字符串解析为 Decimal；请求体超过 1 MB 返回 413
  - storeId 不属于当前租户返回 404；platformStoreId 与绑定不一致返回 409 STORE_BINDING_MISMATCH
  - 按 (tenantId, storeId, planId, bizDate) 写入，只有 capturedAt 比已有值更新时才覆盖；不发出 `ingest.completed`
- [X] T068 [P] 实现 `server/src/ingest/services/collect-errors.service.ts` 和 `web/app/api/extension/collect-errors/route.ts`：pageMarker 长度超过 200，或者包含路径以外的字符时，直接丢弃这条上报；按 (tenantId, kind, step, code, pluginVersion) 在 1 小时内合并计数，并调用 `shared/alert.ts`（告警码 `COLLECT_FAILED`）。在同一个 service 中实现 `POST /api/extension/sync-rounds`（`web/app/api/extension/sync-rounds/route.ts`）：校验 outcome 和 code 都是已定义的值，按 roundId 幂等写入 SyncRoundSummary；并提供运营统计函数 `syncSuccessRate(storeId?, from, to)`，计算方式为 DONE ÷ (全部 − SKIPPED_LOGIN)（002 SC-002）
- [X] T069 编写 `server/tests/integration/ingest/extension-endpoints.test.ts`：三个接口的正常流程；capturedAt 更早的快照不会覆盖已有值；不合法的 pageMarker 被丢弃；1 小时内同一错误合并为一条告警；sync-rounds 重复上报同一个 roundId 时只保留一条，成功率计算正确；跨租户用例（租户 B 写入租户 A 的店铺返回 404）

---

## Phase 11: 来自 001 的配套任务

- [X] T070 实现 `server/src/ingest/jobs/purge-handler.ts`：在 `shared/events.ts` 中登记订阅 `store.purge` 和 `tenant.purge`（队列 `ingest-events`）。收到 `store.purge {tenantId, storeId}` 时，删除该店铺的 Order、BillFlow、PromoDaily、ProductDaily、PromoRealtimeSnapshot、IngestBatch、IngestRowError、SyncStatus，以及原始文件（`deleteStoreRawFiles`）；`tenant.purge` 时再删除 ExtensionErrorReport、SyncRoundSummary。删除必须幂等，完成后调用 001 的 `purgeAck(tenantId, storeId, 'ingest')`；同时编写 `server/tests/integration/ingest/purge-handler.test.ts`，覆盖重复投递和跨租户不误删
- [X] T071 001 落地后，把 T057 的 AdminAuditLog 迁移到 001 的 AuditLog：编写数据迁移脚本，并把 `reparse.service.ts` 改为写 AuditLog（action = `operator.reparse`）；`reparse` 接口的鉴权改为 001 的运营方会话（001 contracts/stub-replacements.md）
  - 已随 001 US7 完成（295f0ab）：迁移 `20260927070611_audit_unify` 把 AdminAuditLog 数据转入 AuditLog 后删除旧表；`reparse.service.ts` 写 AuditLog（`operator.reparse`）；`/api/admin/ingest/reparse` 使用 `withOperator`。测试：`tests/integration/ingest/us6-reparse.test.ts`、`tests/integration/auth/audit-coverage.test.ts`

---

## Dependencies & Execution Order

```text
005 T001–T006, T013, T019–T021 ──▶ Phase 1 ──▶ Phase 2 ──▶ US1（MVP）──▶ 005 US1 接入段
                                                    ├──▶ US2
                                                    ├──▶ US3 ──▶ 005 US2/US3 接入段
                                                    ├──▶ US4 ──▶ 006 商品漏斗
                                                    ├──▶ US5
                                                    └──▶ US6（需要 US1 或 US3 的写入器才有数据可以重新解析）
                                                                   └──▶ Phase 9
```

- **US1–US5** 都只依赖 Phase 2，彼此独立；US6 依赖至少一个写入器。
- 以下任务都会修改 `writers.ts`，必须依次执行：T036、T047、T050。
- 以下任务都会修改 `schema.prisma`，必须依次执行：T034、T046、T050、T057。
- 以下任务都会修改 `process.ts`，必须依次执行：T024、T040、T053、T056。

## Parallel Examples

```text
# Phase 2 中可以同时进行：
T005 storage | T007 incoming | T008 quota | T009 alert | T012 types | T013 money | T014 readers | T015 header | T016 decide | T018 pdd-rules

# Phase 2 完成后，各故事的测试和适配器可以同时进行：
T030 T031 T032 (US1) | T038 T039 (US2) | T042 T043 T045 (US3) | T049 (US4) | T052 (US5)
```

## Implementation Strategy

1. **现在（M0）**：什么都不执行。拿到样本后整理出 `report-totals.json`，并记下各类报表的真实列名、编码、说明行和状态值，用来校准 T018、T032、T033、T042、T044、T045、T049。
2. **M0 通过后**：005 Phase 1/2A → 003 Phase 1–2 → 003 US1 → **停下来验证**（订单能入库、能发出事件）→ 005 US1 接入段，这样就有了第一条端到端的利润链路。
3. 依次完成 003 US3 → 005 US2/US3 接入段 → 003 US2、US5 加固 → US4 → US6 → Phase 9。

## Notes

- 共 71 个任务（其中 T065–T069 是为 002 插件新增的配套接口，T070–T071 是为 001 新增的配套任务）
- 所有 schema 变更都用 `prisma migrate dev`；所有 raw SQL 都必须带 `tenant_id = $1`，并由 T029 覆盖
- 禁止在日志、错误详情、告警中写入单元格原文

---

## T063 quickstart 验证记录（2026-09-27，M0 前，使用仅供测试的虚构报表规格）

| 节 | 命令 | 结果 |
|---|---|---|
| 1 解析引擎单元测试 | `pnpm --filter server test ingest adapters/pdd` | 13 个文件 48 个测试通过（原文档中的过滤词 `ingest/core` 匹配不到单元测试目录，已改为 `ingest`） |
| 2 M0 样本核对 | `pnpm --filter server test:golden ingest` | SKIPPED：没有 M0 报表样本，拼多多 ReportSpec 也未注册 |
| 3 集成流程 1–10 | `pnpm --filter server test:integration ingest` | 11 个文件 53 个测试通过；场景 1–10 分别由 pipeline、us1-order、us2-format、us5-pii、tenant-isolation、us6-reparse 覆盖 |
| 3 性能 11 | `RUN_PERF=1 ... perf.test.ts` | 1 万行 2.2 秒（SC-001 ≤ 2 分钟）；90 批 × 1,000 行重新解析 21 秒（SC-006 ≤ 15 分钟） |
| 4 与 005 联调 | — | 待 005 接入段（T043）实现后验证 |

未覆盖、需 M0 后补验：拼多多真实报表的列名、编码与说明行（T033、T043–T045、T049）；address 规则误报率；xlsx 流式读取回退。

