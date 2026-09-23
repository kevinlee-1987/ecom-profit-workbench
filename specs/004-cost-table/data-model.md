# Data Model: 成本表与卖家费用配置

**Feature**: 004-cost-table | **Date**: 2026-09-23

通用约定与 005 一致：所有表都有 `tenantId`；金额为 `Decimal(18,4)`，比率为 `Decimal(12,8)`；时间存 UTC；
「日」按 Asia/Shanghai 切分。

---

## 1. CostRecord（满足 005 data-model A4）

| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId | | |
| keyType | `MERCHANT_CODE` \| `SKU_ID` \| `PRODUCT_ID` | 匹配顺序 MERCHANT_CODE > SKU_ID > PRODUCT_ID（逻辑在 005 `matchCost` 中） |
| keyValue | string，去掉首尾空格，不能为空 | |
| storeId | string? | 为空表示多店共用；`keyType ∈ {SKU_ID, PRODUCT_ID}` 时必须有值（CHECK 约束） |
| unitCost | Money，≥ 0 | |
| effectiveFrom | date | `1970-01-01` 表示适用全部历史（research R3） |
| version | int | 乐观锁，每次修改加 1 |
| createdBy, updatedBy, createdAt, updatedAt | | |

唯一性（FR-002，用两个部分唯一索引实现）：
- `storeId IS NULL`：(tenantId, keyType, keyValue, effectiveFrom)
- `storeId IS NOT NULL`：(tenantId, storeId, keyType, keyValue, effectiveFrom)

索引：(tenantId, keyType, keyValue, effectiveFrom DESC)，用于 005 按键取成本。

## 2. CostChangeLog（FR-013，只追加）

`id, tenantId, entity: COST | SELLER_FEE, entityId?（删除后仍保留原 id）, action: CREATE | UPDATE | DELETE, before JSON?, after JSON?,
actorUserId, source: IMPORT | ONLINE, importBatchId?, at`

before 和 after 都保存整条记录的快照（成本：keyType、keyValue、storeId、unitCost、effectiveFrom；费用配置：该行的全部字段）。

## 3. 导入

### CostImportBatch
| 字段 | 说明 |
|---|---|
| id, tenantId, storeId | storeId 是导入时所在的店铺，「仅本店」的行写入这个店铺 |
| fileName, fileSize | 不保存文件原件（research R1） |
| status | 见状态机 |
| counts | `{new, changed, unchanged, error, warning}` |
| missingColumns | string[]；有值时状态为 FORMAT_REJECTED |
| mode | 确认时选择：`ALL_VALID_ROWS`（只导入正确的行）；「全部取消」对应 CANCELLED 状态 |
| createdBy, confirmedBy?, createdAt, previewReadyAt?, committedAt?, expiresAt | expiresAt = previewReadyAt + 24 小时 |

```text
PARSING ─┬─▶ FORMAT_REJECTED
         ├─▶ FAILED（系统错误）
         └─▶ PREVIEW_READY ─┬─▶ COMMITTING ─┬─▶ COMMITTED
                            │                ├─▶ STALE（预览后目标记录被他人修改，research R2）
                            │                └─▶ FAILED（已回滚）
                            ├─▶ CANCELLED
                            └─▶ EXPIRED（超过 24 小时）
```

### CostImportRow
| 字段 | 说明 |
|---|---|
| id, tenantId, batchId, sheet (`SKU` \| `PRODUCT`), rowNumber | |
| keyType, keyValue, storeId? | 按 US1-4、US1-5 的规则得出：有商家编码时键为商家编码，只有 SKU ID 时键为 SKU ID；「按商品」页的键为 PRODUCT_ID |
| unitCost?, effectiveFrom?, dateRule | `EXPLICIT` \| `FIRST_ALL_HISTORY` \| `REPRICE_TODAY`（research R3） |
| action | `NEW` \| `CHANGED` \| `UNCHANGED` \| `ERROR` |
| targetRecordId?, targetVersion?, previousUnitCost? | CHANGED 时有值，提交时用来核对 version |
| errors | `{field, code, message}[]`；code 包括 `KEY_EMPTY`、`COST_INVALID`、`COST_NEGATIVE`、`DATE_INVALID`、`DUPLICATE_IN_FILE`、`SCOPE_INVALID` |
| warnings | `ZERO_COST`、`AFFECTS_STORES:{n}` |
| productName?, skuSpec? | 仅用于在预览中展示 |

## 4. SellerFeeConfig（满足 005 data-model B2，由 004 维护，research R9）

| 字段 | 说明 |
|---|---|
| id, tenantId, storeId | |
| productId? | 为空表示店铺默认 |
| waybillPerOrder | Money?；店铺默认行必须有值，商品覆盖行可以为空（为空时沿用店铺默认值） |
| packagingPerUnit | Money?；规则同上 |
| returnRecoveryRatio | Ratio?，取值 [0,1]；规则同上 |
| effectiveFrom | date |
| version | int |
| createdBy, createdAt | |

- 唯一键：(tenantId, storeId, productId, effectiveFrom)，productId 为空时同样用部分唯一索引处理。
- 修改时新增一行；未修改的字段从同一范围（店铺默认或同一商品）的上一行复制。
- 变更历史写入 CostChangeLog，`entity = SELLER_FEE`。

## 5. SkuCatalog（research R6）

`tenantId, storeId, productId, skuId, merchantCode?, productName?, skuSpec?, firstSeenAt, lastSeenAt`；
唯一键 (tenantId, storeId, skuId)。由 `ingest.completed` 触发的增量刷新维护。

## 6. OutboxEvent（共享，research R8）

`id, tenantId, type, payload JSON, createdAt, emittedAt?, attempts`；在业务事务中写入，由 worker 的发布循环发出。

---

## 对其他功能的要求

- **003 Order**：新增可选字段 `productName?`、`skuSpec?`。
  另外建以下索引，供删除前统计受影响订单数（FR-012）和 005 重算使用：
  (tenantId, merchantCode, orderedAt)、(storeId, skuId, orderedAt)、(storeId, productId, orderedAt)。
- **005 data-model A4**：已经是 keyType / keyValue 结构，与本文件一致。
- **005 data-model B2**：商品覆盖行的字段可以为空，取值时逐字段回退到店铺默认值；标注「由 004 维护」。
