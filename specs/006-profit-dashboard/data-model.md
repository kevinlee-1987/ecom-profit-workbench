# Data Model: 利润看板

**Feature**: 006-profit-dashboard | **Date**: 2026-09-27

006 **不新增数据库表**（偏好保存在 Cookie 中，见 research R8；导出文件不保存，见 R11）。
本文件记录：A. 读取哪些上游数据；B. 需要上游补充的字段；C. 查询服务返回的视图模型；D. 校验规则。

---

## A. 读取的上游数据（全部只读）

| 来源 | 实体 | 用途 |
|---|---|---|
| 001 | Store（id、tenantId、name、status、syncEnabled、boundAt、purgedAt） | 店铺选择、暂停同步标记、首次同步判断；**只取 `status = ACTIVE` 的店铺**，UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 和已永久删除的店铺一律视为不存在 |
| 001 | `visibleFrom(scope)`、`PermissionChecker` | 可查看范围（R7）、写入口是否显示（FR-022） |
| 003 | SyncStatus | 同步超时提示、「数据更新于」（R6） |
| 003 | ProductDaily | 商品漏斗（R10） |
| 003 | Order（productId、skuId、productName、skuSpec、merchantCode、refundType、bizDate） | 商品名称与搜索、SKU 下钻、退款单数 |
| 003 / 002 | PromoRealtimeSnapshot | 计划行的今日实时花费（FR-010） |
| 004 | `getSellerFeeStatus(scope, storeId)` | 面单包材未设置提示（FR-018） |
| 005 | StoreProfitState | RunSnapshot、重算中（R4） |
| 005 | ProfitDaily | 利润总览、多店汇总、SKU 排行、漏斗的利润列 |
| 005 | OrderProfit、OrderProfitComponent、OrderProfitEvent | 订单下钻与追溯（FR-024） |
| 005 | ProductBreakeven、PlanProfitability | 保本 ROI 看板（FR-007–FR-011） |
| 005 | UnmatchedBillFlow、UnallocatedPromo | 店铺层面单独一行（FR-016） |

所有读取都通过带 `TenantScope` 的 repo 函数，并受 005 R12 的 Prisma tenant 守卫约束。

---

## B. 需要上游补充的字段（跨功能影响）

### B1. 005 ProfitDaily（C8）新增

| 字段 | 类型 | 说明 |
|---|---|---|
| combinedProfit | Money | Σ（订单已对账 ? actualProfit : estimatedProfit），不含成本缺失订单（research R5） |
| settledOrderCount | int | actualProfit 有值的订单数 |
| settledIncome | Money | 这些订单的 income 之和，用于「已结算占比」 |
| promoPendingCount | int | `promoPending = true` 的订单数，看板显示「推广费待更新」（spec 边界情况「部分报表缺失」） |
| byFeeKind[k].combined | Money | 已对账订单取 ACTUAL 行、其余取 ESTIMATED 行之和 |

新增索引：`(tenantId, runId, dateBasis, bizDate)`、`(tenantId, runId, dateBasis, productId, bizDate)`（research R13）。

### B2. 005 PlanProfitability（C10）新增

| 字段 | 类型 | 说明 |
|---|---|---|
| productDetail | JSON | `[{productId, spend, gmv, gmvShare, breakevenRoi?, flag}]`，计划所推各商品的明细（FR-011）；gmvShare 为 Ratio，Σ = 1 |

### B3. 005 profit-query.service 扩充

- 所有查询函数增加可选参数 `runs?: RunSnapshot`（research R4）
- `products` 增加：按 (storeId, productId) 分行、`q` 搜索（商品名称、商品 ID、商家编码）、`costMissingOnly`、返回 `productName`、`orderCount`、`combinedProfit`
- 新增 `productSkus(scope, storeId, productId, from, to, dateBasis, runs?)`：按 SKU 汇总 OrderProfit
- `orders` 增加 `productId`、`skuId` 过滤
- 新增 `storesOverview(scope, storeIds, from, to, dateBasis, window, runs?)`：每店一行（research R9）

### B4. 004 新增只读函数

`getSellerFeeStatus(scope, storeId) → {configured: boolean}`（research R6）。

---

## C. 视图模型（查询服务 → 页面 / Route Handler）

金额、比率一律是 **Decimal 字符串**，在页面用 `fmtMoney` / `fmtRoi` / `fmtPct` 格式化（FR-002）。

### C1. DashboardScope（research R3）
`{tenantId, userId, role, storeIds[], visibleFrom: date | null, canWrite: {cost, sellerFee}}`

### C2. DashboardFilter（从 URL 解析）
| 字段 | 取值 | 默认 |
|---|---|---|
| stores | `all` 或 storeId 列表 | Cookie 中的上次选择，否则 `all` |
| platform | （009）`ALL` 或平台注册表中的平台（`PDD`、`TAOBAO`）；与 stores 取交集，交集为空时结果为空、不报错 | Cookie 中的上次选择，否则 `ALL` |
| preset | `today` `yesterday` `last7` `last30` `thisMonth` `lastMonth` `custom` | `last7` |
| from, to | date（北京时间） | 由 preset 推出 |
| granularity | `day` `week` `month` | `day` |
| basis | `ORDER_DATE` `SETTLEMENT_DATE` | `ORDER_DATE` |
| window | `1` `7` `14` `30` | `7`（受 visibleDays 限制） |
| sort, order, page, pageSize | 各看板白名单 | 各看板默认 |

解析后得到 `{filter, clampedFrom: boolean}`；`clampedFrom = true` 时显示「升级后可查看更早数据」。

### C3. AlertSet（research R6）
```
{ dataUpdatedAt: datetime | null,
  stores: [{ storeId, storeName,
             syncStale: [{kind, lastSuccessAt, lastFailure}],
             syncPaused: boolean, firstSyncPending: boolean,
             sellerFeeMissing: boolean, rebuilding: boolean }],
  costCoverage: {ratio, belowThreshold: boolean, missingProducts: [...]} }
```

### C4. BreakevenView（US1）
- `lossPlans[]`：`{storeId, planId, planName, planType, spend, gmv, actualRoi?, breakevenRoi?, verdict, estimatedLoss, lossPer100, suggestedMinRoi?, lossWithoutPromo, realtime?: {spend, gmv, capturedAt}}`，默认按 estimatedLoss 降序
- `plans[]`：同上，全部计划
- `products[]`：`{storeId, productId, productName, breakevenRoi?, prePromoMargin, flag, effectiveWindowDays, skuDetail[]}`
- `planProducts[planId]`：B2 的 productDetail（展开时读取）

### C5. OverviewView（US2）
- `series[]`：`{bucket, income, combinedProfit, estimatedProfit, actualProfit, settledIncomeRatio}`
- `promoPendingOrderCount`：所选范围内推广费待更新的订单数，大于 0 时在指标卡下方提示
- `totals`：同上字段 + `byFeeKind{k: {estimated, actual, combined}}` + `unmatchedBillTotal`、`unallocatedPromoTotal`
- `variance[]`（打开差异面板时读取）：沿用 005 `/api/profit/variance`

### C6. ProductRankView（US4）
`rows[]`：`{storeId, storeName, productId, productName, income, combinedProfit, estimatedProfit, actualProfit, margin?, isLoss, costMissing}`，
margin = combinedProfit ÷ **计入利润的成交额**（costedIncome，成本缺失订单的成交额不计入分母，与 005 一致；为 0 时为空）；全部订单都缺成本的商品 `costMissing = true`，不参与排序，单独分组。

### C7. StoresOverviewView（US5）

（所有视图的利润率分母都是计入利润的成交额，见 C6。）

`rows[]`：`{storeId, storeName, income, combinedProfit, estimatedProfit, actualProfit, margin?, lossPlanCount, syncPaused, syncStale: boolean}`，
外加合计行：金额求和、margin 用合计重新计算（FR-025）。

### C8. FunnelView（US6）
`rows[]`：`{storeId, productId, productName, visitors?, orderBuyers?, paidBuyers?, paidUnits?, paidAmount?, refundOrders, orderConv?, payConv?, refundRate?, combinedProfit, margin?}`；
商品日数据缺失时漏斗字段为 null（页面显示「暂无数据」），分母为 0 时比率为 null（显示「—」）。

### （009）平台相关字段
- C4 的计划行增加 `platformLabel`、`planTypeLabel`，商品行增加 `platformLabel`；C6、C7、C8 的每行增加 `platformLabel`（店铺的显示名：拼多多 / 淘宝 / 天猫）
- C5 增加 `feeLabels{feeKind: 名称}`：所选店铺的平台和店铺类型都相同时用它的叫法，否则用通用名称；差异面板按店铺的 `byStore[]` 每项带 `platformLabel`、`feeLabels`
- 导出的 products、loss-plans 增加「平台」列

---

## D. 校验与规则

- `from ≤ to`；自定义范围最长 366 天；`from` 截取到 `visibleFrom`
- `window` 必须 ≤ visibleDays（不限时任意）；非法值回退默认值，Route Handler 返回 `400 VALIDATION`
- `stores` 中每个 id 都必须属于当前租户且 `status = ACTIVE`，否则整个请求 404（research R3）
- `sort` 只接受各视图白名单中的字段；`pageSize ≤ 200`
- 周从周一开始，按北京时间；`month` 按自然月
- 导出行数 ≤ 20,000（research R11）
