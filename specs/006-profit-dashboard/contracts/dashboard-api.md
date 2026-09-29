# Contract: 看板 HTTP 接口

由 `web/` 的 Route Handler 实现。两组接口：

1. **`/api/profit/**`**：实现 005 contracts/profit-api.md 的读接口，并按本文件第 2 节扩充参数和字段
2. **`/api/dashboard/**`**：本功能新增

## 1. 通用约定

- 全部要求用户会话（`sid`）；运营方会话、未登录 → `401`
- 没有 `dashboard.read` 权限 → `403`（当前三个角色都有，这条是保护性规则）
- `storeId` / `storeIds` 中任何一个不属于当前租户 → `404 NOT_FOUND`，与店铺不存在时的响应**完全相同**
- `tenantId` 只取自会话，请求中出现 `tenantId` 参数时忽略
- 日期参数为北京时间的 `YYYY-MM-DD`；`from` 早于 `visibleFrom` 时自动截取，响应带 `"clampedFrom": true`
- 金额、比率以字符串返回，保留完整精度；不返回 JSON number
- 每个响应带 `"rebuildingStoreIds": [...]`（research R4）和 `"visibleFrom": "YYYY-MM-DD" | null`
- 错误格式沿用 005：`{ "error": { "code": "...", "message": "..." } }`，code 新增 `EXPORT_TOO_LARGE`
- 所有接口只读，**不提供任何会写入平台后台的接口**
- （009）所有看板接口新增可选参数 `platform=ALL|PDD|TAOBAO`（默认 `ALL`，也会记进 Cookie `dash_pref`；取值不在平台注册表中时 `400 VALIDATION`）：
  - 与 `stores` / `storeIds` 取交集；交集为空时返回空结果，不报错
  - 按单店查询的接口（orders、variance、skus、订单追溯）以 `storeId` 为准，平台参数不改变查询的店铺

## 2. 对 005 读接口的扩充

| 接口 | 扩充 |
|---|---|
| `GET /api/profit/summary` | `series[]` 和合计增加 `combinedProfit`、`orderCount`、`settledOrderCount`、`settledIncome`，合计另加 `promoPendingOrderCount`；`byFeeKind[k]` 增加 `combined`；增加 `costCoverage` 下的 `missingCostProducts[].productName` |
| `GET /api/profit/products` | 增加参数 `q`、`costMissingOnly`；每行增加 `storeId`、`productName`、`orderCount`、`combinedProfit`、`costMissing`；`sort` 增加 `combinedProfit`；增加跨页汇总 `summary: {productCount, lossCount, lossProfit, lossIncome, lossMargin}`（lossMargin 与行内利润率同一口径，分母为计入利润的成交额）（与排行同一范围：按 `q` 过滤、不含全部缺成本的商品；2026-09-28） |
| `GET /api/profit/products/:productId/skus` | **新增**。Query：`storeId`（必填）、`from`、`to`、`dateBasis`。返回每个 SKU 的 `skuId`、`skuSpec`、`merchantCode`、`income`、`combinedProfit`、`estimatedProfit`、`actualProfit`、`margin`、`orderCount` |
| `GET /api/profit/orders` | 增加参数 `productId`、`skuId` |
| `GET /api/profit/breakeven` | `plans[]` 每行增加 `storeId`、`productDetail[]`（005 data-model C10 新增字段）；`window` 超出套餐可查看天数时返回 `400 VALIDATION` |
| `GET /api/profit/orders/:orderId/events` | `:orderId` 为平台订单号（orderNo），必须同时带 `storeId`；按 (storeId, orderNo) 查询 |

`variance` 按 005 原样实现。

（009）平台相关的返回字段：

| 接口 | 新增 |
|---|---|
| `GET /api/profit/products` | `rows[]`、`costMissing[]` 每行增加 `platformLabel`（「拼多多」「淘宝」「天猫」） |
| `GET /api/profit/breakeven` | `plans[]` 每行增加 `platformLabel`、`planTypeLabel`（计划类型的中文名，来自店铺所在平台的注册表，不认识的类型原样显示）；`products[]` 每行增加 `platformLabel` |
| `GET /api/profit/orders` | 每条增加 `lineNo`；`components[]` 每项增加 `feeLabel`（按店铺的「平台 + 店铺类型」显示的费用项名称） |
| `GET /api/profit/orders/:orderId/events` | 增加 `platformLabel` 和 `lines[]`：这笔订单的所有行，每行 `{lineNo, order, profit, events}`，按 lineNo 排序；顶层 `order`、`profit`、`events` 为第一行（拼多多只有一行）；费用项带 `feeLabel` |
| `GET /api/dashboard/stores-overview` | 每店一行增加 `platformLabel` |
| `GET /api/dashboard/funnel` | 每行增加 `platformLabel` |

## 3. 新增接口

### `GET /api/dashboard/alerts`
Query：`storeIds`、`from`、`to`。返回 data-model C3 的 AlertSet。

### `GET /api/dashboard/stores-overview`
Query：`storeIds`、`from`、`to`、`dateBasis`、`window`（亏钱计划数使用的统计期，默认 7）、`sort`、`order`。
返回 data-model C7。

### `GET /api/dashboard/breakeven-realtime`
Query：`storeIds`。返回今天（北京时间）的 PromoRealtimeSnapshot：`[{storeId, planId, spend, gmv, capturedAt}]`。
只用于在计划行上附加显示，不参与任何合计（FR-010）。

### `GET /api/dashboard/funnel`
Query：`storeIds`、`from`、`to`、`sort`（`visitors` | `payConv` | `combinedProfit` | `margin`）、`order`、`page`、`pageSize`。
返回 data-model C8。

### `GET /api/dashboard/export`
Query：`view=overview|products|loss-plans`，其余参数与对应看板相同。
- 成功：`200`，`Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`，
  `Content-Disposition: attachment; filename*=UTF-8''{看板名}_{店铺}_{from}_{to}.xlsx`
- 超过 20,000 行：`413 EXPORT_TOO_LARGE`
- 单元格按展示规则取整（research R11）；数据受租户隔离和 visibleFrom 截取

| view | 工作表与列 |
|---|---|
| overview | 「明细」：日期桶、销售额、综合利润、预估利润、实际利润、已结算占比；「合计」：各费用项的预估 / 实际 / 综合 |
| products | 店铺、平台（009）、商品 ID、商品名称、销售额、综合利润、预估利润、实际利润、利润率、是否亏损、是否成本缺失 |
| loss-plans | 店铺、平台（009）、计划名称、类型、花费、成交额、实际 ROI、保本 ROI、估算亏损、每 100 元亏损、建议最低目标 ROI、标记 |

## 4. 负向测试清单（SC-005）

每个接口都要有以下用例，期望结果相同：

| 用例 | 期望 |
|---|---|
| storeId 属于其他租户 | 404，响应体与「不存在的 storeId」逐字节一致 |
| storeIds 中混入一个其他租户的店铺 | 404 |
| 运营方会话（`op_sid`） | 401 |
| 未登录 | 401 |
| orderNo / productId 属于其他租户的店铺 | 404 |
| 免费版请求 8 天前的数据 | 200，数据从 visibleFrom 开始，`clampedFrom = true` |

## 5. 实现说明（2026-09-27）

- `storeIds`、`storeId`、`stores`（逗号分隔或 `all`）三种写法都接受；按单店查询的接口（orders、variance、skus、订单追溯）必须带 `storeId`，否则 400
- 日期口径参数 `dateBasis` 与 `basis` 同义
- `GET /api/profit/products` 返回 `{total, summary, page, pageSize, rows[], costMissing[]}`：`rows` 为参与排序的商品（按店铺 + 商品分行，带 storeName），`costMissing` 为全部订单都缺成本的商品
- 利润率分母为计入利润的成交额（data-model C6）
- 订单追溯响应：`{order, profit: {status, components[], ...} | null, events[]}`；（009）另有 `platformLabel` 和 `lines[]`，见第 2 节
- （009）利润总览页（`getOverviewView`，页面直接调用，不经 HTTP）带 `feeLabels: {feeKind: 名称}`：所选店铺的平台和店铺类型都相同时用它的叫法，否则用通用名称；
  「预估—实际差异」（`getVarianceView`）的 `byStore[]` 每项带 `platformLabel`、`feeLabels`。`/api/profit/summary`、`/api/profit/variance` 的响应不含这两个字段
