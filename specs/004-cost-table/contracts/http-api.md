# Contract: 成本与费用配置接口

实现位置：`web/app/api/costs/**` 和 `web/app/api/seller-fee/**`。
所有接口都要求登录，tenantId 取自会话；storeId 不属于该租户时返回 404。
写接口要求 `canManageCosts` 权限，没有权限返回 403。
金额以字符串形式传递，如 `"20.0000"`。错误统一返回 `{error:{code,message}}`。

## 模板与导入

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/costs/template?storeId=&source=all\|missing` | 下载 xlsx 模板，格式见 template-format.md；`source=missing` 时只包含缺成本的 SKU（US3） |
| POST | `/api/costs/imports` | multipart：`file`（xlsx/csv，≤ 10 MB）、`storeId`、`sheet`（仅 CSV 时必填：`SKU` 或 `PRODUCT`）。返回 `202 {batchId}`；每租户每小时超过 30 次时返回 429 |
| GET | `/api/costs/imports/:batchId` | `{status, counts, missingColumns, expiresAt}` |
| GET | `/api/costs/imports/:batchId/rows?action=&page=` | 预览行，包含 action、dateRule、生效日期、原成本、新成本、errors、warnings、商品名、规格 |
| POST | `/api/costs/imports/:batchId/confirm` | body `{mode: "ALL_VALID_ROWS"}` → `202`；批次已过期返回 410 EXPIRED；批次已被他人修改时，最终状态为 STALE |
| POST | `/api/costs/imports/:batchId/cancel` | → CANCELLED |

## 成本记录

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/costs/records?storeId=&q=&keyType=&page=` | 列表：显示当前店铺用得到的成本，也就是本店记录加上共用记录，每条都标明是本店还是共用 |
| GET | `/api/costs/records/:id/history` | 这条记录所在的键 + 范围下的全部记录和变更历史 |
| POST | `/api/costs/records/reprice` | 调价：`{keyType, keyValue, storeId?, unitCost, effectiveFrom}` → 新建一条记录；同键、同范围、同日期已有记录时返回 409 DUPLICATE |
| PATCH | `/api/costs/records/:id` | 修正：`{unitCost?, effectiveFrom?, expectedVersion}`；版本不一致返回 409 CONFLICT；改后的生效日期与同键、同范围的另一条记录重复时返回 409 DUPLICATE |
| GET | `/api/costs/records/:id/impact` | 删除前预估影响：`{affectedOrders, dateFrom, dateTo, fallback: "PREVIOUS_RECORD" \| "COST_MISSING"}`（FR-012） |
| DELETE | `/api/costs/records/:id?expectedVersion=` | 删除 |

所有写操作都在一个事务中完成：写 CostChangeLog，并向 outbox 写入 `cost.changed`（见 events.md）。

## 缺成本清单

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/costs/missing?storeId=&from=&to=` | 调用 005 的 `missingCostSkus`，按成交额从高到低返回 `[{productId, skuId, merchantCode, productName, skuSpec, orderCount, income}]` |

## 卖家费用配置（从 005 profit-api 移入，research R9）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/seller-fee?storeId=` | `{configured: boolean, storeDefault: {...当前生效}, overrides: [{productId, ...}], history: [...]}`；`configured = false` 时由页面显示 FR-017 的提示 |
| PUT | `/api/seller-fee/store-default` | `{storeId, waybillPerOrder, packagingPerUnit, returnRecoveryRatio, effectiveFrom, expectedVersion?}`；三个字段都必填 |
| PUT | `/api/seller-fee/products/:productId` | `{storeId, waybillPerOrder?, packagingPerUnit?, returnRecoveryRatio?, effectiveFrom, expectedVersion?}`；没传的字段沿用店铺默认值 |
| DELETE | `/api/seller-fee/products/:productId?storeId=&expectedVersion=` | 删除该商品的覆盖设置 |

服务层另外导出只读函数 `getSellerFeeStatus(scope, storeId) → {configured: boolean}`，与 GET 接口的 `configured` 判断相同，供 006 看板的提示区使用（006 research R6）。

`returnRecoveryRatio` 取值 `[0,1]`，前端以百分比显示。每次写入都会发出 `config.changed`。
