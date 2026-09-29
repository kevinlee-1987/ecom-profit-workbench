# Contract: 利润 HTTP 接口

由 `web/` 的 Route Handler 实现（R1），业务逻辑调用 `server` 包里的服务。
所有接口都要求登录，`tenantId` 取自服务端会话。请求里的 `storeId` 必须属于该租户，否则返回 `404`
（不用 403，避免泄露其他租户店铺是否存在）。

金额和比率一律以**字符串**形式返回（如 `"12.3400"`），保留完整精度，由前端按 FR-023 格式化；不返回 JSON number。

## 读接口（供 006 看板和 007 AI 体检使用）

### `GET /api/profit/summary`
Query: `storeIds`（逗号分隔，缺省为全部店铺）、`from`、`to`、`dateBasis=ORDER_DATE|SETTLEMENT_DATE`（默认 ORDER_DATE）、`granularity=day|week|month`

```json
{
  "rebuilding": false,
  "series": [{ "bucket": "2026-09-01", "income": "...", "estimatedProfit": "...", "actualProfit": "...",
               "byFeeKind": { "GOODS_COST": { "estimated": "...", "actual": "..." } } }],
  "costCoverage": "0.9712",
  "missingCostProducts": [{ "productId": "...", "skuId": "...", "merchantCode": "...", "orderCount": 12 }],
  "unmatchedBillTotal": "...", "unallocatedPromoTotal": "..."
}
```

### `GET /api/profit/products`
Query: `storeIds`、`from`、`to`、`dateBasis`、`sort=profit|margin`、`order`、`page`、`pageSize`。
返回每个商品的 income、estimatedProfit、actualProfit、margin、isLoss。

> 006 对 summary、products、orders、breakeven 做了扩充（综合利润、按店分行、搜索、SKU 汇总接口、计划的商品明细），并新增 `GET /api/profit/products/:productId/skus`；以 006 contracts/dashboard-api.md 第 2 节为准。所有查询函数增加可选参数 `runs?: RunSnapshot`，同一次请求内读同一个 run（006 research R4）。

### `GET /api/profit/orders`
Query: `storeId`、`from`、`to`、`status?`、`costMissing?`、`page`。
返回订单利润列表，每条带 components（含 source 和 params），供追溯使用（FR-008）。

### `GET /api/profit/orders/:orderId/events`
返回订单利润状态变化的历史（FR-018）。

> （009）订单列表的每条和订单追溯的费用项都带 `feeLabel`（按店铺的「平台 + 店铺类型」显示的费用项名称）；订单列表每条带 `lineNo`。
> 订单追溯（`:orderId` 为平台订单号，`?storeId=`）返回这笔订单的所有行 `lines[]`（每行 `{lineNo, order, profit, events}`，按 lineNo 排序），顶层的 `order`、`profit`、`events` 为第一行（拼多多只有一行），另有店铺的 `platformLabel`。以 006 contracts/dashboard-api.md 为准。

### `GET /api/profit/variance`
Query: `storeId`、`from`、`to`、`limit`。
返回预估与实际差异最大的订单和费用项（FR-019，US3 场景 3）。

### `GET /api/profit/breakeven`
Query: `storeIds`、`window=1|7|14|30`（默认 7）。

统计期按北京时间**截止到昨天**，只包含完整的天，不含今天：`window=1` 就是昨天这一整天，`window=7` 是昨天往前 7 天。今天的推广花费只通过实时快照展示（006 FR-010），不进入任何统计期结果。

```json
{
  "products": [{ "productId": "...", "breakevenRoi": "4.00000000", "prePromoMargin": "0.25000000",
                 "flag": "OK", "effectiveWindowDays": 7, "skuDetail": [] }],
  "plans": [{ "planId": "...", "planName": "...", "planType": "SEARCH", "spend": "1000.0000",
              "gmv": "3000.0000", "actualRoi": "3.00000000", "breakevenRoi": "4.00000000",
              "verdict": "LOSS", "estimatedLoss": "250.0000", "lossPer100": "25.0000",
              "suggestedMinRoi": "4.00", "lossWithoutPromo": false }]
}
```

## 配置接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/PUT | `/api/profit/config/fee-rules?storeId=` | GET 返回生效规则，并标明每条来自适配器默认值还是租户覆盖；PUT 只写覆盖值。（009）覆盖值按店铺所在平台读写；PUT 可带 `shopType`，只能与 `allStores: true` 一起用，且必须是这个平台的店铺类型，表示只对这种店铺类型生效，否则 400 `VALIDATION`；每条覆盖值带 `shopType` |
| POST | `/api/profit/rebuild` | body `{storeId, from, to, reason}`；先校验配额，超额返回 `429`；已有重建在跑返回 `409` |

## 错误格式

`{ "error": { "code": "QUOTA_EXCEEDED" | "REBUILD_IN_PROGRESS" | "VALIDATION" | "NOT_FOUND", "message": "..." } }`

## 明确不提供

任何会写入平台后台的接口，比如调整推广出价（宪章原则 I）。
