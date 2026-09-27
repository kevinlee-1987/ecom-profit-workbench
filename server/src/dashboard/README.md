# dashboard — 利润看板（006）

只读看板：保本 ROI、利润总览、SKU 排行与下钻、多店汇总、商品漏斗、数据可信度提示、导出 Excel。规格见 `specs/006-profit-dashboard/`。

## 只读边界

- **不写任何表，也不计算利润**：数字全部来自 005 的结果表（ProfitDaily、PlanProfitability、ProductBreakeven、OrderProfit）和 003 的 SyncStatus、ProductDaily、PromoRealtimeSnapshot、Order；看板只做筛选、合并、比率重算和排序
- 页面上没有任何修改出价、暂停计划的入口；`web/app/api/profit/**`、`web/app/api/dashboard/**` 只导出 GET（`web/tests/api/dashboard.test.ts`、`web/tests/readonly.test.ts` 检查）
- 今日实时推广快照只附加在计划行上显示，不参与任何合计

## 一次请求的流程

`openDashboard(deps, who, params, {view, prefs})`（`access.ts`），Route Handler（`web/lib/dashboard/route.ts`）和页面（`web/lib/dashboard/page-context.ts`）都走它：

1. 套餐可查看范围（`VisibleRangeProvider`，正式实现按套餐计算，不缓存，升级后下一次请求立即生效）
2. 筛选条件（`filter.ts`）：URL → 浏览器 Cookie `dash_pref` 中的上次选择 → 默认值；日期按北京时间；from 早于 visibleFrom 时截取；统计期不能超过可查看天数；非法参数回退默认值并记入 errors（接口返回 400，页面照常渲染）
3. 店铺鉴权：只认本租户 ACTIVE 店铺；请求的店铺中任何一个不满足，整个请求 404「店铺不存在或无权查看」，与不存在的店铺完全相同
4. RunSnapshot：一次读出所选店铺的生效 run，这次请求的所有查询都用它（005 查询函数的 `runs` 参数），重算切换时同一页不会出现新旧混合

## 提示判定

规则集中在纯函数 `alerts.ts` 的 `evaluateAlerts`（单元测试逐条覆盖）：

| 提示 | 判定 |
|---|---|
| 同步超时 | 同步开启时，订单 / 资金 / 推广 / 商品任一类最后成功早于 24 小时前（恰好 24 小时不算）；从未成功时以绑定时间起算 |
| 已暂停同步 | syncEnabled = false，此时不再报同步超时 |
| 首次同步中 | 绑定不满 24 小时且没有任何一类成功过 |
| 面单包材未设置 | 004 `getSellerFeeStatus` |
| 成本覆盖率不足 | < 0.95（Decimal 比较），缺失商品按成交额降序取前 20 |
| 重算中 | RunSnapshot 中 rebuilding |

「数据更新于」取所选店铺订单报表最后成功时间中最早的一个。

## 比率

分母为 0 时为 null（页面显示「—」）；多店、多日合计时先加总再相除，不对各店比率求平均。
利润率 = 综合利润 ÷ **计入利润的成交额**（成本缺失订单的成交额不计入分母，与 005 一致）。

## 导出

`services/export.ts` 的 `EXPORT_VIEWS` 登记 `overview`、`products`、`loss-plans`；与页面同一套筛选条件和查询，同步生成，不落盘。
单元格按展示规则取整（金额 2 位、ROI 2 位、比率百分数 1 位），超过 20,000 行返回 413 `EXPORT_TOO_LARGE`。

## 新增看板接口时

1. 用 `dashboardRoute(view, handler)` 包装（只导出 GET）
2. 在 `web/tests/api/dashboard.test.ts` 的 `CASES` 中登记测试参数，否则测试失败；登记后自动跑负向清单（他租户 404 且与不存在逐字节一致、运营方会话和未登录 401）
3. worker 中没有会话的场景用 `systemDashboardScope`（007），Route Handler 禁止调用
