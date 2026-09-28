---
description: "Task list for 004-cost-table"
---

# Tasks: 成本表与卖家费用配置

**Input**: Design documents from `/specs/004-cost-table/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 II（跨租户负向测试）、III（成本口径可追溯）都要求可验证；
spec 的 SC-004 要求调价、修正、删除的影响范围 100% 符合定义。每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：本功能不依赖 M0 实测结论，M0 前可以执行。实现顺序排在 005 核心、003 管道之后。

**前置依赖**：
- 005 T001–T006（monorepo、decimal）、T013（tenant）、T021（worker）
- 003 T002（web 骨架）、T007（incoming）、T008（`assertNoStubsInProduction`）、T013（parseMoney）、T014（readers）、T022（SessionResolver）、T025（`shared/events.ts`）
- 005 的 `matchCost`（T028）：用于删除前统计受影响订单数和 US5 的验证
- 005 的 `missingCostSkus`（T041）：用于 US3，在它完成前用替身

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: US1–US5，与 spec.md 对应

---

## Phase 1: Setup

- [X] T001 在 `server/package.json` 中加入 xlsx 读写库（生成模板要支持下拉框数据验证），版本先用 Context7 核对后再锁定（research R5）
- [X] T002 [P] 在 `server/vitest.config.ts` 的 unit 和 integration project 中加入 `tests/unit/costs/**`、`tests/integration/costs/**`
- [X] T003 [P] 如果 001 还没提供页面框架：在 `web/` 中配置 Tailwind，并创建最简的登录后外壳 `web/app/(app)/layout.tsx`（顶部导航 + 店铺切换占位），001 实现时再替换

---

## Phase 2: Foundational

**Purpose**: 共享 outbox、权限接口、成本记录和变更历史、单元格与键的解析、受影响日期的计算。各故事都依赖这些。

- [X] T004 实现 `server/src/shared/outbox.ts`，并在 `server/prisma/schema.prisma` 中新增 OutboxEvent（`id, tenantId, type, payload JSON, createdAt, emittedAt?, attempts`），执行 `prisma migrate dev --name shared_outbox`（实际与 T006 合并在迁移 `costs_base` 中；另加 `nextAttemptAt` 字段实现退避）：
  - `writeEvent(tx, scope, type, payload)`：必须在调用方的事务中写入
  - 发布循环：取 `emittedAt` 为空的事件 → 通过 003 T025 的 `shared/events.ts` 的 `publish` 发出 → 设置 emittedAt；失败时 attempts 加 1，并按指数退避重试
  - 在 `server/src/worker.ts` 中启动发布循环
  - 编写 `server/tests/unit/shared/outbox.test.ts`：事务回滚时事件也不存在；发布失败后会重试
- [X] T005 [P] 实现 `server/src/shared/permission.ts`：`PermissionChecker.canManageCosts(scope, userId)`，提供 `AllowAllPermissionChecker` 和测试用的 `DenyAllPermissionChecker` 两个替身；把 AllowAll 替身登记到 003 T008 的 `assertNoStubsInProduction()` 中（research R10）
- [X] T006 在 `server/prisma/schema.prisma` 中新增 CostRecord 和 CostChangeLog，字段与 data-model §1、§2 一致，执行 `prisma migrate dev --name costs_base`。在迁移 SQL 中手写以下约束：
  - CHECK「`keyType IN ('SKU_ID','PRODUCT_ID')` 时 storeId 必须不为空」
  - CHECK `unit_cost >= 0`
  - 部分唯一索引：`storeId IS NULL` 时 (tenantId, keyType, keyValue, effectiveFrom)；`storeId IS NOT NULL` 时 (tenantId, storeId, keyType, keyValue, effectiveFrom)
  - 普通索引 (tenantId, keyType, keyValue, effectiveFrom DESC)

  CostChangeLog 的字段为 `entity: COST | SELLER_FEE`、`action: CREATE | UPDATE | DELETE`、`source: IMPORT | ONLINE`
- [X] T007 [P] 在 `server/src/costs/core/types.ts` 中定义 KeyType（`MERCHANT_CODE, SKU_ID, PRODUCT_ID`）、DateRule（`EXPLICIT, FIRST_ALL_HISTORY, REPRICE_TODAY`）、ImportAction（`NEW, CHANGED, UNCHANGED, ERROR`）、错误码（`KEY_EMPTY, COST_INVALID, COST_NEGATIVE, DATE_INVALID, DUPLICATE_IN_FILE, SCOPE_INVALID`）、警告（`ZERO_COST, AFFECTS_STORES`）、`ALL_HISTORY_DATE = '1970-01-01'`
- [X] T008 [P] 实现 `server/src/costs/core/cell.ts`（research R11）：
  - `parseUnitCost`：复用 003 的 parseMoney，另外去掉「/件」「每件」；< 0 报 COST_NEGATIVE，无法解析报 COST_INVALID，= 0 给出 ZERO_COST 警告
  - `parseEffectiveDate`：接受 `YYYY-MM-DD`、`YYYY/M/D` 和 Excel 日期序列号，其他格式报 DATE_INVALID

  同时编写 `server/tests/unit/costs/cell.test.ts`
- [X] T009 [P] 实现 `server/src/costs/core/key.ts` 的 `deriveKey(sheet, row, importStoreId)`：
  - 有商家编码时，键为 MERCHANT_CODE；「全部店铺」对应 storeId 为空，「仅本店」对应 storeId = importStoreId
  - 只有 SKU ID 时，键为 SKU_ID，storeId = importStoreId；这种行填了「全部店铺」时报 SCOPE_INVALID
  - 「按商品」页的键为 PRODUCT_ID，storeId = importStoreId
  - 商家编码和 SKU ID 都没有时报 KEY_EMPTY

  同时编写 `server/tests/unit/costs/key.test.ts`，覆盖 US1-4、US1-5、US5-3
- [X] T010 实现 `server/src/costs/repo/cost-record.repo.ts`，第一个参数都是 TenantScope：
  - `findByKeyScope`、`findByKeys`（批量）、`create`
  - `update(id, patch, expectedVersion)`、`delete(id, expectedVersion)`：版本不一致时抛 `ConflictError`
  - storeId 必须属于该租户，否则抛 NotFound
- [X] T011 实现 `server/src/costs/repo/change-log.repo.ts`（依赖 T006） 的 `append(tx, scope, {entity, entityId, action, before, after, actorUserId, source, importBatchId?})`
- [X] T012 [P] 实现 `server/src/costs/core/affected-range.ts` 的 `buildCostChangedEvent(changes)`，规则见 contracts/events.md：新增取新记录的 effectiveFrom；修正取新旧日期中较早的那个；删除取原记录的日期；最终取所有变更中的最小值，keys 去重。同时编写 `server/tests/unit/costs/affected-range.test.ts`
- [X] T013 [P] 扩展 003 的 `server/src/ingest/core/readers.ts`：`readXlsx(path, {sheetName?})` 支持按工作表名读取，并提供 `listSheets(path)`；在 `server/tests/unit/ingest/readers.test.ts` 中补充多工作表的用例
- [X] T014 编写 `server/tests/integration/costs/tenant-isolation.test.ts`：租户 B 读写租户 A 的成本记录返回 404；租户 A 的共用成本不会被租户 B 查到；传入其他租户的 storeId 创建 SKU 键记录会被拒绝。各故事完成后在这里补充对应接口的用例

**Checkpoint**: 各故事可以开始

---

## Phase 3: User Story 1 - Excel 模板批量导入 (Priority: P1) 🎯 MVP

**Goal**: 下载预填好的模板 → 上传 → 查看预览 → 确认后原子写入，并发出一条 `cost.changed`

**Independent Test**: quickstart 2.1–2.5；US1-1 到 US1-7

- [X] T015 [US1] 在 `server/prisma/schema.prisma` 中新增 CostImportBatch、CostImportRow、SkuCatalog，字段与 data-model §3、§5 一致：
  - CostImportBatch.status：`PARSING, FORMAT_REJECTED, FAILED, PREVIEW_READY, COMMITTING, COMMITTED, STALE, CANCELLED, EXPIRED`
  - SkuCatalog 唯一键 (tenantId, storeId, skuId)

  执行 `prisma migrate dev --name costs_import`
- [X] T016 [P] [US1] 在 `server/src/costs/core/template-columns.ts` 中定义工作表名（「填写说明」「按 SKU」「按商品」）、各页的列名和必需列，与 contracts/template-format.md 完全一致
- [X] T017 [US1] 实现 `server/src/costs/repo/sku-catalog.repo.ts` 和 `server/src/costs/jobs/catalog-refresh.ts`：通过 `shared/events.ts` 的 `subscribe` 在队列 `cost-events` 上订阅 `ingest.completed`（kind 为 ORDER 或 PRODUCT），从 003 的 Order 表中按受影响日期范围 upsert SkuCatalog（productName、skuSpec、merchantCode 都取最新值），并维护 lastSeenAt；在 `server/src/worker.ts` 中注册
- [X] T018 [US1] 实现 `server/src/costs/services/template.service.ts` 和 `web/app/api/costs/template/route.ts`：
  - 生成 xlsx 的三页
  - 「按 SKU」页：预填 SkuCatalog 中的商品，「单件成本」填当前生效成本；「适用范围」为下拉框，有商家编码的行默认「全部店铺」，没有的固定为「仅本店」
  - 「按商品」页：每个商品一行，商品来自 SkuCatalog 和 003 的 ProductDaily 的并集，这样没出过单的商品也能录成本（FR-005）；预填当前的商品级成本
  - `source=missing` 参数先预留，由 T033 实现
- [X] T019 [P] [US1] 编写 `server/tests/unit/costs/preview.test.ts`：
  - 四种动作的判定
  - FR-009：键没有任何成本时为 FIRST_ALL_HISTORY（生效日期 1970-01-01），已有成本时为 REPRICE_TODAY
  - 没填日期、成本与当前相同 → UNCHANGED
  - 填了日期、与已有记录日期相同、成本不同 → CHANGED，并带上 targetVersion 和 previousUnitCost
  - 文件中同键、同范围、同日期重复 → DUPLICATE_IN_FILE
  - 会改动共用成本时给出 AFFECTS_STORES 警告
- [X] T020 [US1] 实现 `server/src/costs/core/preview.ts` 的 `decideRow(parsedRow, existingForKeyScope, today, storeCount)`，纯函数（research R3），让 T019 通过
- [X] T021 [US1] 实现 `server/src/costs/jobs/preview.ts`：
  1. 用 `listSheets` 找到两页；CSV 按上传时的 sheet 参数处理
  2. 按列名识别表头：两页都不存在，或缺少必需列 → FORMAT_REJECTED，并写入 missingColumns
  3. 逐行解析，「单件成本」为空的行跳过
  4. 批量查出现有记录，逐行调用 decideRow
  5. 写入 CostImportRow，统计 counts
  6. 批次进入 PREVIEW_READY，设置 expiresAt = 当前时间 + 24 小时
  7. 删除 incoming 文件

  每个错误和警告都通过 `server/src/costs/core/messages.ts`（本任务一并实现）翻译成卖家能看懂的中文，带行号和列名，例如「第 12 行『单件成本』：不能为负数」（SC-006）；为 messages.ts 编写 `server/tests/unit/costs/messages.test.ts`，覆盖所有错误码和警告

  未知列一律丢弃（research R1）
- [X] T022 [US1] 实现 `server/src/costs/jobs/commit.ts`，全部在一个事务中完成：
  1. 核对所有 CHANGED 行的 targetVersion，以及 NEW 行对应的键、范围、日期是否已被他人创建；不一致 → STALE，不写入任何数据
  2. 创建或更新成本记录
  3. 写入 CostChangeLog（source = IMPORT，带 importBatchId）
  4. 用 `buildCostChangedEvent` 生成一条事件，写入 outbox
  5. 批次进入 COMMITTED
- [X] T023 [US1] 实现 `server/src/costs/services/import.service.ts` 和对应的 Route Handler，放在 `web/app/api/costs/imports/**`，行为与 contracts/http-api.md 一致：
  - POST 上传：≤ 10 MB；每个租户每小时最多 30 次，超出返回 429；没有权限返回 403；CSV 必须带 sheet 参数
  - GET 批次、GET 预览行（可按 action 过滤、分页）
  - POST confirm：批次已过期返回 410
  - POST cancel
- [X] T024 [P] [US1] 实现 `server/src/costs/jobs/expire-imports.ts`：每小时把超过 expiresAt 的 PREVIEW_READY 批次改为 EXPIRED，并删除它的预览行；在 worker 中注册
- [X] T025 [US1] 实现页面 `web/app/(app)/costs/import/page.tsx`：
  - 下载模板、上传、轮询批次状态
  - 预览表：按新增、变更、未变、出错分页签；每行显示生效日期和采用的规则（「适用全部历史」或「今天调价」）；变更行显示原成本和新成本；显示警告
  - 确认（只导入正确的行）和取消
  - FORMAT_REJECTED 时显示缺少哪些列
- [X] T026 [US1] 编写 `server/tests/integration/costs/us1-import.test.ts`：
  - quickstart 2.1–2.5，以及 US1-4 到 US1-7
  - FORMAT_REJECTED
  - 过期的批次确认时返回 410
  - 确认后恰好写入一条 outbox 事件
  - 与 005 联调（005 US1 接入段完成后启用）：确认导入后，005 中相关订单的利润在 5 分钟内按新成本更新（SC-003；测试环境通常是秒级）
  - 在 T014 中补充导入接口的跨租户用例
- [X] T027 [P] [US1] 编写 `server/tests/integration/costs/perf.test.ts`（设置 `RUN_PERF=1` 时才运行）：1 万行预览 ≤ 30 秒，确认写入 ≤ 60 秒（SC-002）。2026-09-27 本机实测：预览 3.7 秒，确认写入 19.9 秒

**Checkpoint**: 成本可以导入，005 US1 已经有成本可用

---

## Phase 4: User Story 2 - 在线调价、修正、删除 (Priority: P2)

**Goal**: 三种操作对历史订单的影响范围清晰、可追溯，并且能防止并发覆盖

**Independent Test**: quickstart 2.6、2.7；US2-1 到 US2-4

- [X] T028 [P] [US2] 编写 `server/tests/integration/costs/us2-edit.test.ts`：
  - US2-1 到 US2-4
  - 调价时同键、同范围、同日期已有记录 → 409 DUPLICATE
  - 用过期的 expectedVersion 修正或删除 → 409 CONFLICT
  - CostChangeLog 中有完整的前后快照
  - 三种操作发出事件的 effectiveFrom 都符合 contracts/events.md（SC-004）
  - 删除前 impact 接口返回的订单数与实际一致
  - 修正时把生效日期改成与同键、同范围的另一条记录相同 → 409 DUPLICATE
- [X] T029 [US2] 实现 `server/src/costs/services/cost-record.service.ts`：
  - `reprice`、`correct`、`delete`：每个操作都在一个事务中完成，同时写 CostChangeLog（source = ONLINE）和 outbox
  - `impact(recordId)`：找出这条记录生效期间内匹配该键的候选订单（使用 003 Order 的索引），用 005 的 `matchCost` 计算删除前后各自的匹配结果，统计会改变的订单数；fallback 返回 `PREVIOUS_RECORD` 或 `COST_MISSING`
  - `history(recordId)`
- [X] T030 [US2] 实现 Route Handler：`web/app/api/costs/records/route.ts`（GET 列表）、`reprice/route.ts`（POST）、`[id]/route.ts`（PATCH、DELETE）、`[id]/history/route.ts`、`[id]/impact/route.ts`；所有写接口都要校验权限；在 T014 中补充这些接口的跨租户用例
- [X] T031 [US2] 实现页面 `web/app/(app)/costs/page.tsx`：
  - 成本列表：可搜索，每条标明是「本店」还是「共用」
  - 单个 SKU 的历史抽屉
  - 「调价」和「修正」两个对话框，分别用文字说明对历史利润的影响
  - 删除前显示 impact 返回的受影响订单数
  - 遇到 409 时提示「数据已被他人修改」，并刷新数据

---

## Phase 5: User Story 3 - 补录缺成本的商品 (Priority: P3)

**Goal**: 缺成本清单按成交额排序，可以导出为模板批量补录

**Independent Test**: quickstart 3；US3-1、US3-2

- [X] T032 [P] [US3] 编写 `server/tests/integration/costs/us3-missing.test.ts`：
  - 用 `MissingCostProvider` 替身返回 14 个 SKU，检查清单按成交额排序
  - `template?source=missing` 只包含这 14 个 SKU
  - 005 US1 接入段完成后，补充一个真实联调用例：导入成本后清单变短
- [X] T033 [US3] 实现 `server/src/costs/services/missing.service.ts`：通过 `MissingCostProvider` 接口调用 005 的 `missingCostSkus(scope, storeId, from?, to?)`，005 完成前使用替身；实现 `web/app/api/costs/missing/route.ts`；在 template.service 中实现 `source=missing`
- [X] T034 [US3] 实现页面 `web/app/(app)/costs/missing/page.tsx`：显示清单（商品名、规格、商家编码、SKU ID、订单数、成交额），支持单个在线补录（调用 reprice，不填日期时按 FR-009）和「导出为模板」

---

## Phase 6: User Story 4 - 面单、包材赠品、退货可回收比例 (Priority: P4)

**Goal**: 按店铺设置默认值，按商品覆盖，都带生效日期；变更后发出 `config.changed`

**Independent Test**: quickstart 2.10；US4-1 到 US4-3

- [X] T035 [US4] 在 `server/prisma/schema.prisma` 中新增 SellerFeeConfig，字段与 data-model §4 一致，执行 `prisma migrate dev --name costs_seller_fee`。在迁移 SQL 中手写以下约束：
  - CHECK「店铺默认行（productId 为空）的三个字段都必须有值」
  - CHECK `return_recovery_ratio BETWEEN 0 AND 1`
  - CHECK 金额 ≥ 0
  - 两个部分唯一索引：productId 为空时 (tenantId, storeId, effectiveFrom)；productId 不为空时 (tenantId, storeId, productId, effectiveFrom)
- [X] T036 [P] [US4] 编写 `server/tests/unit/costs/seller-fee.test.ts`：新增一行时，未修改的字段从同一范围的上一行复制；商品覆盖行允许字段为空；能正确计算出本次改了哪些字段（用于 `config.changed.fields`）
- [X] T037 [US4] 实现 `server/src/costs/repo/seller-fee.repo.ts` 和 `server/src/costs/services/seller-fee.service.ts`：
  - `get`：返回 configured、当前生效的店铺默认值、商品覆盖、历史
  - `putStoreDefault`、`putProduct`、`deleteProduct`：带版本校验
  - 每次写入都写 CostChangeLog（entity = SELLER_FEE），并向 outbox 写入 `config.changed {tenantId, storeId, what: 'SELLER_FEE', productId?, effectiveFrom, fields}`
- [X] T038 [US4] 实现 Route Handler `web/app/api/seller-fee/route.ts`（GET）、`store-default/route.ts`（PUT）、`products/[productId]/route.ts`（PUT、DELETE），行为与 contracts/http-api.md 一致；在 T014 中补充这些接口的跨租户用例
- [X] T039 [US4] 实现页面 `web/app/(app)/settings/seller-fee/page.tsx` 和组件 `web/components/SellerFeeBanner.tsx`：`configured = false` 时显示「面单、包材未设置，利润偏高」，并带设置入口（FR-017）；这个组件供 006 的利润页面使用
- [X] T040 [US4] 编写 `server/tests/integration/costs/us4-seller-fee.test.ts`：US4-1 到 US4-3；商品覆盖行只填了面单时，其他字段回退到店铺默认值（结合 005 的读取逻辑验证）；只改可回收比例时，事件中 `fields = ['returnRecovery']`

---

## Phase 7: User Story 5 - 多店共用成本 (Priority: P5)

**Goal**: 共用成本只录一次；店铺可以单独覆盖；影响范围在界面上一目了然

**Independent Test**: quickstart 2.8；US5-1 到 US5-3

- [X] T041 [P] [US5] 编写 `server/tests/integration/costs/us5-shared.test.ts`：
  - US5-1、US5-2：用 005 的 matchCost 验证，店铺 1 和 3 按 30 元，店铺 2 按 28 元
  - 预览中 AFFECTS_STORES 的店铺数正确
  - US5-3：对 SKU_ID 或 PRODUCT_ID 键调价时，storeId 为空 → 400 SCOPE_INVALID
- [X] T042 [US5] 在 `server/src/costs/services/cost-record.service.ts` 中完善两点：
  - reprice 对 keyType 为 SKU_ID 或 PRODUCT_ID 且 storeId 为空的请求，返回 400 SCOPE_INVALID
  - 列表中的共用记录附带「影响 N 个店铺」，即该租户下的店铺数

  在 `web/app/(app)/costs/page.tsx` 中展示店铺数，并提供「为本店单独设置」的入口

---

## Phase 8: Polish & Cross-Cutting

- [X] T043 [P] 编写 `server/tests/integration/costs/permission.test.ts`：注入 `DenyAllPermissionChecker` 后，所有写接口（导入上传和确认、调价、修正、删除、费用配置）都返回 403，读接口正常（FR-020）
- [X] T044 [P] 编写 `server/src/costs/README.md`：说明模板格式契约、FR-009 的日期规则、调价与修正的区别、事件中受影响日期的计算规则
- [X] T045 001 落地后，把 `AllowAllPermissionChecker` 替换为基于角色的实现，并把 `MissingCostProvider` 替身换成 005 的真实实现（上线前必须完成）。2026-09-27：`MissingCostProvider` 已换成 005 的 `profitMissingCostProvider`（web 与 worker 都已接入）；权限默认用 001 的 `MembershipPermissionChecker`（001 T058 完成），VIEWER 调用 cost.write 接口返回 403 由 `web/tests/api/write-endpoints-guarded.test.ts` 覆盖
- [ ] T046 按 `specs/004-cost-table/quickstart.md` 的第 1–3 节逐项验证，把结果记录到本文件末尾；另外人工计时一次：200 个 SKU 的店铺，从下载模板到确认导入完成（不含填写成本的时间）不超过 5 分钟（SC-001）
- [X] T047 运行 `/code-review high` 和 `/security-review`（本功能涉及租户数据和写接口），修复发现的问题；如果口径有变化，同步更新 004 和 005 的相关文档，以及 `docs/PRD.md`「利润口径与成本模型」一节
  - 2026-09-27/28：已由 `/code-review high`（ded7bbb..8171ce8，覆盖本功能全部代码，10 条问题已修复：bf359cb、3e335b4）和按模块并行的安全审查（ded7bbb..3e335b4，采集与成本方向未发现可利用漏洞；全局 2 条已修复：7b97a3e）完成；口径无变化，无需同步文档

---

## Phase 9: 来自 001 的配套任务

- [X] T048 实现 `server/src/costs/jobs/purge-handler.ts`：通过 `shared/events.ts` 在队列 `cost-events` 上订阅 `store.purge` 和 `tenant.purge`。`store.purge` 时删除该店铺的店铺级 CostRecord、SellerFeeConfig、SkuCatalog、CostImportBatch 和 CostImportRow；`tenant.purge` 时再删除共用成本（storeId 为空的 CostRecord）和 CostChangeLog。删除必须幂等，完成后调用 `purgeAck(tenantId, storeId, 'costs')`；同时编写 `server/tests/integration/costs/purge-handler.test.ts`

---

## Phase 10: 来自 006 的配套任务

- [X] T049 在 `server/src/costs/services/seller-fee-status.ts` 中导出只读函数 `getSellerFeeStatus(scope, storeId) → {configured: boolean}`，判断规则与 `GET /api/seller-fee` 的 `configured` 相同（抽出共用函数，T037 的 service 也改为调用它），供 006 看板的提示区使用（006 research R6）；同时编写 `server/tests/unit/costs/seller-fee-status.test.ts`

---

## Dependencies & Execution Order

```text
005 基础 + 003 Phase 1–2 ──▶ Phase 1 ──▶ Phase 2 ──▶ US1（MVP）──┬──▶ US2 ──▶ US5
                                                    │            └──▶ US3（真实数据需要 005 US1 接入段）
                                                    └──▶ US4（只依赖 Phase 2）
                                                                        └──▶ Phase 8
```

- US4 与 US1–US3 相互独立，可以并行。
- 以下任务都会修改 `schema.prisma`，必须依次执行：T004、T006、T015、T035。
- 以下任务都会修改 `cost-record.service.ts`，必须依次执行：T029、T042。
- 以下任务都会修改 `web/app/(app)/costs/page.tsx`，必须依次执行：T031、T042。

## Parallel Examples

```text
# Phase 2：
T005 permission | T007 types | T008 cell | T009 key | T011 change-log | T012 affected-range | T013 readers

# US1：
T016 template-columns | T019 preview test | T024 expire-imports | T027 perf

# US1 完成后，可以同时进行：
US2（T028–T031） | US4（T035–T040）
```

## Implementation Strategy

1. **现在（M0）**：什么都不执行。M0 期间观察卖家的成本表是什么样子：有没有商家编码、是否按规格区分进价、是否有组合装，用来校准模板说明和 FR-009 的默认规则。
2. **M0 通过后**：在 003 US1（订单入库）之后做 004 Phase 1–2 → US1 → **停下来验证**：成本能导入，005 能匹配到成本 → US4（没有费用配置，利润会偏高）→ US2 → US3 → US5 → Phase 8。

## Notes

- 共 49 个任务（T048 是为 001 新增的配套任务，T049 是为 006 新增的配套任务）
- 所有写操作都在同一个事务中写入 CostChangeLog 和 outbox
- 金额用 Decimal，接口中以字符串传递

---

## T046 quickstart 验证记录（2026-09-27，001 与 005 接入段尚未实现，身份、权限、缺成本清单用替身）

| 节 | 命令 | 结果 |
|---|---|---|
| 1 单元测试 | `pnpm --filter server test costs` | 7 个文件 23 个测试通过（文档中的 `costs/core` 过滤词匹配不到目录，实际测试在 `tests/unit/costs/`） |
| 2 集成流程 1–12 | `pnpm --filter server test:integration costs` | 7 个文件 34 个测试通过：us1-import（场景 1–5、9）、us2-edit（6–8）、us4-seller-fee（10）、tenant-isolation（11）、permission（12）、us3-missing、purge-handler |
| 2 性能 | `RUN_PERF=1 … costs/perf.test.ts` | 1 万行预览 3.7 秒（≤ 30 秒），确认写入 19.9 秒（≤ 60 秒） |
| 3 与 005 联调 | — | 待 005 接入段（cost.changed / config.changed 的重算、missingCostSkus）实现后验证 |

未完成：SC-001 的人工计时（200 个 SKU 的店铺，从下载模板到确认导入 ≤ 5 分钟）需要在浏览器里实际操作一次，001 登录上线后由用户完成；完成后再勾选 T046。

