# Contract: 体检清单、阈值与模板句式

位置：`server/src/diagnosis/checks/*.ts`（每项一个纯函数）、`server/src/diagnosis/thresholds.ts`（默认阈值）。
输入全部来自 006 查询服务（research R2）；「本期」「对比期」见 data-model §7。所有比较用 Decimal。
阈值是**初始默认值**，M0/M2 用真实数据校准后修改本文件和 `thresholds.ts`。

严重程度：`HIGH` 高｜`MEDIUM` 中｜`LOW` 低｜`OK` 正常（不进报告问题列表）｜`INSUFFICIENT_DATA` 数据不足（进报告的「未检查」部分）。

## 1. 利润（PROFIT）

| checkId | 判定 | 严重程度 | Facts | 模板句式 |
|---|---|---|---|---|
| `profit.trend` | 综合利润较对比期下降 ≥ 50%，或由正转负 → HIGH；下降 ≥ 20% → MEDIUM；无对比期 → OK（不判断） | | 本期综合利润、对比期综合利润、变化率、本期利润率 | 「综合利润 {本期}，比上期 {对比期} 下降 {变化率}」 |
| `profit.lossProducts` | 存在综合利润 < 0 的商品：亏损合计 ≥ 本期销售额 5% → HIGH，否则 MEDIUM；最多列 5 个（按亏损额） | | 每个商品的综合利润、销售额；亏损合计 | 「{n} 个商品亏损，合计 {亏损合计}，最多的是 {商品}（{亏损额}）」 |
| `profit.costCoverage` | 成本覆盖率 < 80% → HIGH；< 95% → MEDIUM | | 覆盖率、缺失成本商品数 | 「成本覆盖率 {覆盖率}，{n} 个商品缺成本，利润不完整」 |
| `profit.sellerFee` | 任一店铺面单包材未设置 → MEDIUM | | 未设置的店铺数 | 「{n} 家店未设置面单、包材，利润偏高」 |

## 2. 推广 ROI（ROI）

| checkId | 判定 | 严重程度 | Facts | 模板句式 |
|---|---|---|---|---|
| `roi.lossPlans` | 存在 verdict ∈ {LOSS, SPEND_NO_SALES} 的计划 → HIGH；最多列 5 个（按估算亏损） | | 每个计划的花费、实际 ROI、保本 ROI、估算亏损、建议最低目标 ROI；估算亏损合计 | 「{n} 个推广计划在亏钱，合计约亏 {合计}；{计划} 实际 ROI {实际}，低于保本 {保本}，建议目标 ROI 不低于 {建议}」 |
| `roi.lossWithoutPromo` | 存在「不推广也亏损」的商品 → HIGH | | 商品、推广前利润率 | 「{商品} 不推广也亏损（推广前利润率 {利润率}），请先检查成本和售价」 |
| `roi.nearBreakeven` | 存在「接近保本」的计划 → LOW | | 计划、实际 ROI、保本 ROI | 「{计划} 接近保本（实际 {实际}、保本 {保本}）」 |
| 无推广数据 | 本期 PromoDaily 为空 → INSUFFICIENT_DATA | | | 「本期没有推广数据」 |

## 3. 转化（CONVERSION）

| checkId | 判定 | 严重程度 | Facts | 模板句式 |
|---|---|---|---|---|
| `conv.lowPayConv` | 商品访客 ≥ max(100, 店铺商品访客中位数)，且支付转化率 < 店铺支付转化率 × 0.5 → MEDIUM；最多列 5 个（按访客） | | 商品访客、商品支付转化率、店铺支付转化率 | 「{商品} 访客 {访客}，支付转化率 {商品转化} 只有店铺平均 {店铺转化} 的一半不到」 |
| `conv.trend` | 店铺支付转化率较对比期相对下降 ≥ 20% → MEDIUM | | 本期、对比期转化率 | 「支付转化率 {本期}，上期 {对比期}」 |
| 无商品日数据 | 本期 ProductDaily 为空 → INSUFFICIENT_DATA | | | 「商品数据未同步，未检查转化」 |

## 4. 售后（AFTERSALES）

| checkId | 判定 | 严重程度 | Facts | 模板句式 |
|---|---|---|---|---|
| `after.highRefund` | 商品订单数 ≥ 20，且退款率 ≥ max(店铺退款率 × 1.5, 店铺退款率 + 5 个百分点)：≥ 店铺退款率 × 2 → HIGH，否则 MEDIUM；最多列 5 个 | | 商品退款率、订单数、店铺退款率 | 「{商品} 退款率 {商品退款率}，明显高于店铺 {店铺退款率}」 |
| `after.trend` | 店铺退款率较对比期上升 ≥ 3 个百分点 → MEDIUM | | 本期、对比期退款率 | 「退款率 {本期}，上期 {对比期}」 |

## 5. 数据质量（DATA_QUALITY）

| checkId | 判定 | 严重程度 | Facts | 模板句式 |
|---|---|---|---|---|
| `data.syncStale` | 006 `evaluateAlerts` 报同步超时 → HIGH | | 店铺、报表类型、上次成功时间 | 「{店铺} 的{报表}超过 24 小时未同步，结论可能不完整」 |
| `data.variance` | 某费用项预估与实际差额 ≥ 50 元，且 ≥ 预估值的 10% → MEDIUM（≥ 30% → HIGH）；只看已结算订单 | | 费用项、预估、实际、差额 | 「{费用项} 预估 {预估}、实际 {实际}，相差 {差额}，费率设置可能需要调整」 |
| `data.rebuilding` | 有店铺正在重算 → LOW | | 店铺数 | 「{n} 家店正在重算，结果可能变化」 |

## 6. 通用规则

- 多店体检：每个清单项按店分别判定（`storeId` 有值），另外对 `profit.trend`、`roi.lossPlans` 给出一条合计 Finding（`storeId = null`）
- 例外：`profit.sellerFee`、`data.rebuilding` 是店铺设置 / 状态类提示，不按店分别出结论，所有店铺合并为一条，列出涉及的店铺；涉及多家店时 `storeId = null`，只涉及一家店时为该店（2026-09-28，避免多店报告重复同一条提示）
- 每个 Finding 的 Facts 最多 30 个；每类最多列 5 个对象（商品 / 计划），其余只计数
- 没有任何数据的店铺：只产生一条 `INSUFFICIENT_DATA` Finding（spec 边界情况）
- 新增或修改清单项时，必须同时更新本表、`thresholds.ts`、模板句式和单元测试
