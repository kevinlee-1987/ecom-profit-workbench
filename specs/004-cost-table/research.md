# Research: 成本表与卖家费用配置

**Feature**: 004-cost-table | **Date**: 2026-09-23

沿用 005 research 的 R1（workspace）、R3（decimal.js）、R12（租户隔离两层防护）、R14（版本锁定），
沿用 003 research 的 R3（CSV/XLSX 读取器）、R13（web 骨架），以及 003 的 `parseMoney`。

---

## R1. 导入流程：解析和提交都走队列，只保存解析后的行，不保存文件原件

- **Decision**:
  1. `POST /api/costs/imports` 接收文件（≤ 10 MB），在请求线程中只做鉴权、权限和大小校验，然后把文件写入 incoming 临时目录（复用 003 的 `shared/incoming.ts`），
     创建 CostImportBatch（PARSING），入队 `cost.preview`，返回 `202 {batchId}`。
  2. `cost.preview` 任务：读取文件 → 按列名识别表头 → 逐行校验 → 与现有成本比对，得出每行的动作（新增 / 变更 / 未变 / 出错）→
     写入 CostImportRow → 批次进入 PREVIEW_READY → 删除临时文件。
  3. 卖家确认时调用 `POST .../confirm`，入队 `cost.commit`：在一个事务中写入成本记录和变更历史，并写 outbox（R8）。
  4. 未确认的批次 24 小时后变为 EXPIRED，其预览行由清理任务删除。
- **Rationale**:
  - 宪章要求解析走队列；1 万行的预览要在 30 秒内完成（SC-002），放在队列中执行、前端轮询完全可以做到。
  - 成本表不是平台报表，不属于宪章原则 III「原始报表原样保存」的范围。只保存识别出的字段，未知列一律丢弃，
    这样即使卖家误传了含买家信息的文件，也不会留存（宪章原则 I）。
- **Alternatives**: 在请求线程中同步解析（大文件会超时，也不符合宪章的队列要求）；把文件原件存进对象存储（不需要，还会带来个人信息风险）。

## R2. 预览到确认之间的数据一致性

- **Decision**: 每行预览记录都带上目标记录的 id 和 `version`（乐观锁）。提交时逐一核对：
  只要有一条目标记录的 version 变了，或者同一键、同一范围、同一日期被别人新建了记录，
  整批就变为 STALE，不写入任何数据，提示卖家「成本已被他人修改，请重新预览」。
- **Rationale**: FR-006 要求预览期间不写数据，FR-014 要求不静默覆盖；核对 version 的成本很低。

## R3. 未填生效日期时的默认规则（FR-009）

- **Decision**: 在预览阶段按「这个键在该适用范围下是否已有成本记录」来决定：
  - 没有：`effectiveFrom = 1970-01-01`，即适用全部历史订单，`dateRule = FIRST_ALL_HISTORY`
  - 已有：`effectiveFrom = 导入当天`，`dateRule = REPRICE_TODAY`

  「导入当天」在预览时就算好并写入预览行；即使跨天才确认，也使用预览时算出的日期，让卖家看到的就是最终结果。
  判断是否「已有」时，同一批导入中的其他行不算。
  **没填日期、且成本与当前生效成本相同**的行记为 UNCHANGED，不新建记录。因为模板会预填当前成本，
  卖家原样重新上传时，不应该凭空多出一批「今天调价」的记录。
- **Rationale**: 规则在预览中逐行展示，没有意外。用 1970-01-01 表示全部历史，比用 null 更简单，匹配逻辑不需要特殊处理。

## R4. 成本记录的存储与唯一性

- **Decision**: CostRecord 使用 `keyType`（`MERCHANT_CODE` / `SKU_ID` / `PRODUCT_ID`）+ `keyValue` + `storeId?` + `effectiveFrom`。
  - 用两个部分唯一索引实现 FR-002：`storeId IS NULL` 时约束 (tenantId, keyType, keyValue, effectiveFrom)；
    `storeId IS NOT NULL` 时约束 (tenantId, storeId, keyType, keyValue, effectiveFrom)
  - CHECK 约束：`keyType IN ('SKU_ID','PRODUCT_ID')` 时 storeId 必须不为空
  - 删除采用硬删除，并在 CostChangeLog 中保存完整快照

  匹配逻辑只有一份，在 005 的 `matchCost` 中，004 不重复实现。
- **Rationale**: 共用的记录 storeId 为空，用普通唯一索引约束不住（NULL 互不相等），所以拆成两个部分唯一索引。
  匹配规则只放在一处，避免 004 预览和 005 计算的结果不一致。
- **Alternatives**: 用 `'*'` 表示共用（在外键和查询中都要处理这个特殊值，容易出错）。

## R5. 模板格式与适用范围

- **Decision**: 模板为 xlsx，包含三页：「填写说明」「按 SKU」「按商品」。列名是固定的契约，见 contracts/template-format.md。
  - 「按 SKU」页有一列「适用范围」，下拉选择「全部店铺 / 仅本店」：有商家编码的行默认「全部店铺」，只有 SKU ID 的行固定为「仅本店」
  - 如果导入会改动一条共用成本，预览中提示「将影响 N 个店铺」
  - 模板由请求线程直接生成（1 万行在 2 秒以内，不涉及解析）

  生成 xlsx 使用支持数据验证（下拉框）的库，具体库在 M1 开工时核对。
- **Rationale**: 多店卖家的共用成本影响面大，必须在预览中明确告诉卖家（US5）。

## R6. SKU 目录（生成模板、缺成本清单都要用）

- **Decision**: 004 维护一张 `SkuCatalog`：(tenantId, storeId, productId, skuId, merchantCode?, productName?, skuSpec?, firstSeenAt, lastSeenAt)。
  订阅 `ingest.completed`（ORDER、PRODUCT 两类），由任务 `cost.catalog-refresh` 从 003 的 Order 表中按受影响日期范围增量 upsert。
- **跨功能影响**：003 的 Order 需要增加可选字段 `productName`、`skuSpec`（取订单报表中的商品名称和规格列，报表中没有时为空），
  同步修改 003 data-model 和 T031、T033。
- **Rationale**: 模板需要商品名和规格，卖家才认得出是哪个商品；从订单中汇总，不需要额外采集。

## R7. 缺成本清单直接使用 005 的结果

- **Decision**: 缺成本清单直接调用 005 profit-query service 中的 `missingCostSkus(scope, storeId, from?, to?)`，
  数据来自 OrderProfit 中 `costMissing = true` 的订单，按成交额汇总。004 只负责「导出为模板」。
- **Rationale**: 某个 SKU 是否缺成本，取决于完整的匹配规则（三级键、店铺优先、生效日期）；
  004 自己再算一遍，就要复制一份匹配逻辑，两边迟早会不一致。
- **Dependency**: 需要 005 US1 的接入段完成后才能用；在那之前，US3 的集成测试用 005 的替身。

## R8. 变更通知：统一 outbox

- **Decision**: 新增共享的 `OutboxEvent` 表（tenantId, type, payload, createdAt, emittedAt）和 `shared/outbox.ts`。
  成本和费用配置的每次变更，都在同一个事务中写入 outbox；由 worker 中的发布循环发出事件，失败会重试。事件格式如下：
  - `cost.changed {tenantId, storeId?, keys: {keyType, keyValue, storeId?}[], effectiveFrom}`：
    一次导入的所有行合并为一条，effectiveFrom 取这批变更中最早的受影响日期
  - `config.changed {tenantId, storeId, what: 'SELLER_FEE', productId?, effectiveFrom}`
- **跨功能影响**：005 contracts/jobs.md 中 `cost.changed` 的 keys 需要从 `{merchantCode?, skuId?}` 改为 `{keyType, keyValue, storeId?}`，
  以支持商品级成本；005 T071（cost-changed 任务）按新格式查找受影响的订单。
- **Rationale**: 在线修改和批量导入都需要「提交后保证发出事件」。003 当时用批次表上的字段实现，004 的来源更多，
  所以用一张通用的表；003 之后也可以迁移过来，这次不改 003。
- **修正与删除的受影响范围**：effectiveFrom 取原记录的生效日期（修正生效日期时，取新旧日期中较早的那个）。
  005 从这一天起重算所有匹配这个键的订单，范围可能略大于实际受影响的订单，但结果一定正确。

## R9. 卖家费用配置归 004 所有

- **Decision**: SellerFeeConfig 的 schema、读写 API 和页面都归 004。005 只读取，不再自己提供 seller-fee 接口。
  - 商品覆盖行中的字段可以为空，为空时沿用店铺默认值；店铺默认行的三个字段都必须有值
  - 修改时新增一行（带生效日期），未修改的字段从上一行复制
- **跨功能影响**：
  - 005 data-model B2：改为「由 004 维护」，商品覆盖行的字段可以为空，取值时逐字段回退到店铺默认值
  - 005 T035：不再创建 SellerFeeConfig
  - 005 T042 和 profit-api：删除 seller-fee 接口，只保留 fee-rules（平台费率覆盖，仍归 005）
- **Rationale**: FR-016 属于 004 的 spec。两边各做一套接口会重复，也可能冲突。

## R10. 并发与权限

- **Decision**:
  - CostRecord 和 SellerFeeConfig 都有 `version` 字段；修改接口必须带 `expectedVersion`，版本不一致时返回 `409 CONFLICT`
  - 权限通过 `PermissionChecker.canManageCosts(scope, userId)` 接口判断，001 实现前使用放行的替身，并受 003 T008 的 `assertNoStubsInProduction` 约束

## R11. 单元格解析

- **Decision**:
  - 金额：复用 003 的 `parseMoney`，另外去掉「/件」「每件」
  - 日期：接受 `YYYY-MM-DD`、`YYYY/M/D` 和 Excel 日期序列号，其余格式算行级错误
  - 公式单元格取计算结果，合并单元格取左上角的值
  - 成本为 0 时给出 `ZERO_COST` 警告，不算错误

## R12. 配额

- **Decision**: 成本导入不计入宪章所说的「同步 / AI 体检 / 重算」配额。它触发的是 005 的增量重算，005 R12 已经说明增量重算不单独计配额。
  另外设一个防滥用限流：每个租户每小时最多 30 次导入上传。
- **Rationale**: 与 005 R12 保持一致；成本导入由人工发起，频率本来就低。
