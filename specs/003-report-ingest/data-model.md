# Data Model: 报表上传与解析入库

**Feature**: 003-report-ingest | **Date**: 2026-09-23

通用约定与 005 data-model 一致：所有表都有 `tenantId`，建以 tenantId 开头的复合索引；金额为 `Decimal(18,4)`；
时间存 UTC；`bizDate` 按 Asia/Shanghai 切分。

---

## 1. 批次与状态

### IngestBatch
| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId, storeId, platform | | （009）platform 去掉默认值，从店铺绑定复制（`PDD` \| `TAOBAO`） |
| shopType | string? | （009）从店铺绑定复制的店铺类型（重新解析的批次沿用原批次）：淘宝平台为 `TAOBAO` / `TMALL`，拼多多为空；按它查找按店铺类型覆盖的 ReportSpec |
| kind | `ORDER` \| `BILL` \| `PROMO` \| `PRODUCT` | 与 `ingest.completed.kind` 一致 |
| subKind | string? | BILL：`FUND_DETAIL` / `RECONCILIATION`；PROMO：`FULL_SITE` / `SEARCH` / `SCENE`（拼多多）。（009）合法取值按店铺所在平台的注册表 `subKinds` 校验 |
| status | IngestStatus | 见状态机 |
| triggeredBy | `PLUGIN` \| `REPARSE` | |
| parentBatchId | string? | 重新解析时指向原批次；DUPLICATE 批次指向内容相同的已成功批次 |
| fileName, fileSize, fileSha256 | | 部分唯一索引：(tenantId, storeId, kind, fileSha256)，仅约束 status ∈ {SUCCEEDED, PARTIAL} 且 triggeredBy = PLUGIN |
| exportedAt, exportedAtSource | timestamp, `FILE` \| `PLUGIN` | 「较新者为准」的比较依据（R6） |
| rangeFrom, rangeTo | date | 插件请求导出的日期范围；空报表时作为覆盖范围（FR-018）。实现时补充 |
| coverageFrom, coverageTo | date? | 由报表内容推出，解析后回填 |
| rawObjectKey | string? | 只有通过检查后才有值 |
| rawPurgedAt | timestamp? | 超过保存期、原始文件已删除（R10） |
| ruleVersion | string? | 如 `pdd.order@2026-09.1` |
| rowCount, okCount, errorCount | int | |
| unknownColumns | string[] | FR-008 |
| storeIdInReport | string? | 报表中的店铺标识；为空表示报表中没有（FR-005） |
| pluginVersion, platformStoreIdReported | string | 插件上报 |
| failure | JSON? | `{code, message, details}`；details 中不得包含个人信息原文 |
| receivedAt, finishedAt | timestamp | |
| eventEmittedAt | timestamp? | `ingest.completed` 发出的时间；为空且状态成功时，启动时补发（outbox） |

### IngestStatus 状态机

```text
RECEIVED ─▶ SCANNING ─┬─▶ REJECTED_PII
                      ├─▶ REJECTED_STORE_MISMATCH
                      ├─▶ UNREADABLE
                      └─▶ PARSING ─┬─▶ SUCCEEDED
                                   ├─▶ PARTIAL          （错误行 ≤ 1%）
                                   ├─▶ FORMAT_MISMATCH  （缺必需列，或错误行 > 1%）
                                   └─▶ FAILED           （系统错误，已回滚，可重试）
（请求线程）DUPLICATE：命中已成功批次的指纹，不入队
（请求线程）REJECTED_QUOTA：配额不足，只建批次记录并更新 SyncStatus，不保存文件
```

- 以下状态不保存原始文件（rawObjectKey 为空）：REJECTED_*、UNREADABLE、DUPLICATE。FORMAT_MISMATCH 会保存（已通过个人信息检查），可以在规则修正后重新解析。
- 只有 SUCCEEDED 和 PARTIAL 会发出 `ingest.completed`。
- FAILED 可以自动重试 3 次；重试时 incoming 文件还在，因为只有到终态才删除。

### IngestRowError
`id, tenantId, batchId, rowNumber, field, rawValue(截断到 200 字符), reason`。
一个批次最多保存 1,000 条，超出部分只计数。rawValue 在个人信息检查通过之后才会写入，所以不含个人信息。

### SyncStatus（每个店铺、每类报表一行）
`tenantId, storeId, kind, lastSuccessAt?, lastSuccessBatchId?, lastBatchId, lastResult(IngestStatus), lastCount, lastFailure?`；
唯一键 (tenantId, storeId, kind)。

---

## 2. 结构化记录（下游契约，对应 005 data-model 第 A 节）

每张表都带来源字段：`sourceBatchId`、`sourceExportedAt`、`ruleVersion`（FR-022）。
写入规则：`ON CONFLICT (唯一键) DO UPDATE ... WHERE excluded.sourceExportedAt >= 现有.sourceExportedAt`（R6）。

### Order（满足 005 A1）
| 字段 | 说明 |
|---|---|
| tenantId, storeId, platform, orderNo | 唯一键 (storeId, orderNo, lineNo)（009 前为 (storeId, orderNo)） |
| lineNo | （009）子订单号，一笔订单多个商品时的行号，来自 ReportSpec 的子订单号列（OrderRow.lineNo）；拼多多一单一行，为空字符串（默认 `''`） |
| orderedAt, paidAt, shippedAt?, receivedAt? | |
| productId, skuId, merchantCode?, categoryId? | categoryId 供 005 FeeRule 按类目覆盖使用；报表中没有时为空（M0 确认） |
| productName?, skuSpec? | 商品名称和规格，供 004 生成模板和 SkuCatalog（004 research R6）；报表中没有时为空 |
| quantity | int ≥ 1 |
| sellerIncome | Money；口径见 005 A1（M0 校准来源列） |
| province | 只保留省份 |
| rawStatus, orderStatusUnrecognized | 原始订单状态；无法识别时 orderStatusUnrecognized = true 并告警（FR-009） |
| receivedAtSource | `COLUMN` \| `STATUS`；报表没有收货时间列时，由状态推出（M0 确认） |
| rawRefundStatus?, refundType?, refundAmount?, refundedAt?, goodsReturned? | refundType 只在退款完成后有值（FR-014） |
| refundStatusUnrecognized | boolean；为 true 时 refundType 为空并告警（R8） |
| bizDate | 下单日，用于计算事件的日期范围 |

### BillFlow（满足 005 A2）
| 字段 | 说明 |
|---|---|
| tenantId, storeId, platform, flowNo | 唯一键 (storeId, flowNo) |
| orderNo? | （009）一笔订单有多行时，005 按各行成交收入比例把流水分摊到行；BillFlow 暂无子订单号列【M0：淘宝账单是否带子订单号】 |
| rawType, rawTypeUnrecognized | FeeKind 在 005 中映射（R8） |
| amount | 收入为正、扣费为负 |
| occurredAt, bizDate | bizDate 取 occurredAt 所在日 |

### PromoDaily（满足 005 A3）
`tenantId, storeId, planId, planName, planType, productId, bizDate, spend, gmv`；
唯一键 (storeId, planId, productId, bizDate)。

### ProductDaily（FR-017，供 006 使用）
`tenantId, storeId, productId, bizDate, visitors, orderBuyers, paidBuyers, paidUnits, paidAmount`；
唯一键 (storeId, productId, bizDate)；计数类字段为 int ≥ 0。

---

## 3. 校验规则（ReportSpec 中的 rowSchema）

- 必需列缺失 → 整份 FORMAT_MISMATCH（FR-007）。
- 行级：必需值为空、`quantity < 1`、金额无法解析、日期无法解析 → 写入 IngestRowError（FR-012）。
- 金额解析：去掉千分位和「元」，`(12.30)` 视为 `-12.30`，全角数字转成半角；结果必须能精确表示为 Decimal，否则算行级错误（FR-010）。
- 错误率 = errorCount ÷ rowCount；> 0.01 时整份 FORMAT_MISMATCH，≤ 0.01 且 > 0 时为 PARTIAL。
- 空报表：rowCount = 0 → SUCCEEDED，coverage 取插件上报的日期范围，照常发出事件。

---

## 4. 插件配套实体（来自 002）

PromoRealtimeSnapshot、ExtensionErrorReport 和 SyncRoundSummary 的字段见 002 data-model §B，由本功能建表（tasks T065）。
实时推广快照只供看板展示，不发 `ingest.completed`，不进入 005 的计算。

（009）ExtensionErrorReport 新增 `platform`（默认 `PDD`，旧版插件不上报平台），唯一键改为 (tenantId, platform, kind, step, code, pluginVersion, windowStart)，合并计数按平台分开。
PromoRealtimeSnapshot 的 `planType` 按店铺所在平台的推广计划类型校验。

## 5. 平台通用化（009）

- 迁移：`server/prisma/migrations/20260928120000_platform_generalize`。
- 平台差异来自服务端平台注册表 `server/src/platforms/`（`platform()`、`isPlatform`、`displayLabel`、`validShopType`），入库不写平台 if-else。
- 上传时的平台以店铺绑定为准；插件带上的 `platform` 与绑定不一致时拒收（409 `PLATFORM_MISMATCH`），不建批次。
