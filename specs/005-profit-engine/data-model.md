# Data Model: 利润引擎

**Feature**: 005-profit-engine | **Date**: 2026-09-23

## 通用约定

- 所有表都有 `tenantId`（非空），并建立以 `tenantId` 开头的复合索引（宪章原则 II）。
- 金额 `Money` 列类型为 `Decimal(18,4)`；比率和 ROI `Ratio` 列类型为 `Decimal(12,8)`；币种 `currency` 默认 `CNY`（预留多币种）。
- `platform` 字段是平台枚举（MVP 只有 `PDD`），业务逻辑不按平台分支，平台差异由适配器负责映射。
  （009）平台为 `PDD` 或 `TAOBAO`（天猫店属于淘宝平台，店铺类型 `TMALL`）。计算时平台和店铺类型一律取自店铺绑定（Store.platform、Store.shopType），不再从订单推断；
  平台差异通过 `profitPlatform(platform, shopType)`（`server/src/profit/platforms.ts`，读服务端平台注册表 `server/src/platforms/`）取得：费率默认值、退款时可退还的平台费类型、账单原始类型 → FeeKind 的映射。
- 时间统一存 UTC；「日」按 `Asia/Shanghai` 切分，存 `date` 类型的 `bizDate`。

---

## A. 输入实体（由 003 / 004 提供，005 只读）

以下是 005 对上游的**字段要求**。003/004 的解析器 MUST 校验这些字段，缺字段时抛出可读错误。

### A1. Order（003）
| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId, storeId, platform | | |
| orderNo | string | 店铺内唯一；与 storeId 组成唯一键（FR-022 去重）。（009）唯一键改为 (storeId, orderNo, lineNo) |
| lineNo | string | （009）子订单号：一笔订单多个商品时每个商品一行；拼多多一单一行，为空字符串。利润按行计算，每行一条 OrderProfit |
| orderedAt, paidAt | timestamp | paidAt 为空的订单不计算利润 |
| shippedAt, receivedAt | timestamp? | 用于判断是否待结算、退款类型 |
| productId, skuId, merchantCode | string / string / string? | 商品、SKU 与商家编码 |
| categoryId | string? | 类目，供 FeeRule 按类目覆盖；报表中没有时为空，按类目的覆盖规则不生效（M0 确认来源） |
| quantity | int ≥ 1 | |
| sellerIncome | Money | 卖家实际收入口径：已扣商家承担优惠，含平台补贴（M0 校准字段来源） |
| province | string | 仅保留省份（宪章原则 I） |
| refundType | RefundType? | 只表示**已完成**的退款；申请中不填，被撤销或驳回后清空（清空后重算会恢复利润） |
| refundAmount | Money? | |
| refundedAt | timestamp? | |
| goodsReturned | boolean? | 退货退款时货物是否已退回 |

### A2. BillFlow（003）
| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId, storeId, platform | | |
| flowNo | string | 与 storeId 组成唯一键 |
| orderNo | string? | 为空或匹配不到订单时进入未匹配流水 |
| lineNo | string? | （009）流水能对上的子订单号【M0：淘宝账单是否带子订单号】；引擎输入已支持，BillFlow 表暂无此列。一笔订单多行时的分摊见 I 节 |
| rawType | string | 平台原始类型，通过 BillTypeMapping 转成 FeeKind |
| amount | Money | 收入为正、扣费为负 |
| occurredAt | timestamp | 用于结算日视图 |

### A3. PromoDaily（003）
| 字段 | 类型 | 说明 |
|---|---|---|
| tenantId, storeId, planId, planName, planType | | planType：`FULL_SITE` / `SEARCH` / `SCENE`（拼多多）。（009）取值由平台注册表的 `planTypes` 决定，淘宝在 M0 前为空 |
| productId | string | |
| bizDate | date | |
| spend, gmv | Money | gmv 取推广报表的推广成交额 |
| 唯一键 | (storeId, planId, productId, bizDate) | |

### A4. CostRecord（004）
| 字段 | 类型 | 说明 |
|---|---|---|
| tenantId, storeId? | | storeId 为空表示跨店通用；店铺级记录优先 |
| keyType, keyValue | `MERCHANT_CODE` \| `SKU_ID` \| `PRODUCT_ID`, string | 匹配顺序 MERCHANT_CODE > SKU_ID > PRODUCT_ID；SKU_ID 和 PRODUCT_ID 必须有 storeId |
| unitCost | Money | |
| effectiveFrom | timestamp | 生效时间；取订单下单时刻之前最近的一条（FR-002） |

---

## B. 配置实体（005 拥有）

### B1. FeeRule — 平台费率规则（R9）
| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId, platform | | 仅存租户覆盖；平台默认规则在适配器代码中（`adapters/pdd/fee-defaults.ts`，M0 校准），不入库。（009）默认值经平台注册表按「平台 + 店铺类型」取得；淘宝在 M0 前没有默认费率【M0 校准】 |
| shopType? | | （009）为空表示这个平台的所有店铺类型；有值时只对该类型的店生效（例如只对天猫店）。只能与「对这个平台全部店铺生效」一起设置 |
| storeId?, categoryId? | | 覆盖范围，匹配越具体的优先 |
| feeKind | FeeKind | `TECH_SERVICE`、`COMMISSION`、`SHIPPING_INSURANCE` |
| method | `RATE_OF_INCOME` \| `FIXED_PER_ORDER` | |
| value | Decimal | 费率或固定金额 |
| effectiveFrom | timestamp | |
| calibrated | boolean | 适配器默认值在 M0 校准前为 false；租户覆盖值为 true。费用项的 params 中带出这个标记，界面不得把未校准的值表述为已校准 |

> 取值优先级：租户的店铺 + 类目覆盖 > 店铺覆盖 > 类目覆盖 > 租户通用覆盖 > 适配器默认值。默认值随代码版本管理，校准后改代码并补 fixture。
>
> （009）加入店铺类型后的优先级：店铺 + 类目 > 店铺 > 店铺类型 + 类目 > 店铺类型 > 类目 > 租户通用 > 默认值；同一级别取下单时刻已生效的最新一条。
> 读取租户覆盖值时按店铺所在平台过滤，且只取店铺类型为空或与这家店相同的覆盖（修复了 009 前不按平台过滤、可能用到其他平台覆盖值的隐患）。
> 索引：(tenantId, platform, shopType, feeKind)。

### B2. SellerFeeConfig — 卖家费用配置（FR-005，**由 004 维护**，schema 与读写见 004 data-model §4）
| 字段 | 类型 | 说明 |
|---|---|---|
| tenantId, storeId | | |
| productId? | | 为空表示店铺默认值 |
| waybillPerOrder | Money? | 快递面单，每单一票；店铺默认行必须有值，商品覆盖行为空时沿用店铺默认值 |
| packagingPerUnit | Money? | 包材 + 赠品，按件计；规则同上 |
| returnRecoveryRatio | Ratio [0,1]? | 退货可回收比例；规则同上。店铺没有任何配置时，按 1 处理并在结果中标记 |
| effectiveFrom | timestamp | |

### B3. BillTypeMapping（R9，由适配器提供）
`(platform, rawType) → feeKind`。未映射的 rawType 在对账时记为 `OTHER` 并告警（宪章原则 IV）。
（009）映射按「平台 + 店铺类型」从平台注册表取得；淘宝在 M0 前没有映射，账单类型一律视为未映射【M0 校准】。

---

## C. 结果实体（005 拥有）

### C1. StoreProfitState
| 字段 | 说明 |
|---|---|
| tenantId, storeId（唯一） | |
| activeRunId | 当前生效的 ProfitRun（R6） |
| rebuildingRunId? | 正在重建的 run；不为空时看板提示「重算中」 |

### C2. ProfitRun
| 字段 | 说明 |
|---|---|
| id, tenantId, storeId | |
| kind | `INITIAL` / `FULL_REBUILD` |
| rangeFrom, rangeTo | |
| status | `RUNNING` / `SUCCEEDED` / `FAILED` / `SUPERSEDED` |
| reason, startedAt, finishedAt | |

### C3. OrderProfit
| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId, storeId, runId, orderId | | 唯一键 (runId, orderId)；（009）orderId 指向订单的某一行，一笔多行订单有多条 OrderProfit |
| lineNo | | （009）冗余自订单的子订单号；拼多多为空字符串 |
| status | ProfitStatus | 见状态机 |
| costMissing | boolean | 为 true 时不计入合计（FR-003） |
| promoPending | boolean | 该订单下单日的推广报表尚未同步；该日推广报表同步完成后清除，即使商品当日没有推广记录 |
| orderBizDate | date | 下单日视图的归属日期 |
| income | Money | 当前口径的成交收入（冲回后会减少） |
| estimatedProfit | Money | 预估口径 |
| actualProfit | Money? | 对账后才有值 |
| platformSettlementNet | Money? | 该订单账单流水之和（R11） |
| prePromoProfit | Money | 推广前利润，用于保本 ROI |
| calcVersion | int | 每次重算加 1 |

### C4. OrderProfitComponent
| 字段 | 类型 | 说明 |
|---|---|---|
| orderProfitId, tenantId | | |
| feeKind | FeeKind | 见枚举 |
| basis | `ESTIMATED` / `ACTUAL` | 同一 feeKind 可能同时有两行 |
| amount | Money | 成本类为负数 |
| source | Source | `ORDER`（预估的成交收入，来自订单报表）、`COST_TABLE`、`FEE_RULE`、`SELLER_CONFIG`、`PROMO_REPORT`、`HISTORICAL_RATE`、`BILL`、`REFUND` |
| params | JSON | 参数快照，如 `{costRecordId, unitCost, qty}`、`{feeRuleId, rate}`、`{refundRate, sampleSize, scope}` |

### C5. OrderProfitEvent（只追加）
`orderProfitId, tenantId, fromStatus, toStatus, reason, before{estimatedProfit, actualProfit}, after{…}, triggeredBy(jobId), at`

### C6. UnmatchedBillFlow（FR-015）
`tenantId, storeId, billFlowId, feeKind, amount, bizDate`；计入店铺层面的其他费用。

### C7. UnallocatedPromo（FR-007）
`tenantId, storeId, productId, bizDate, amount`；商品当日没有订单时的推广花费，计入店铺层面推广费。

### C8. ProfitDaily — 日汇总（供 006 看板）
| 字段 | 说明 |
|---|---|
| tenantId, storeId, runId, productId?, bizDate | productId 为空表示店铺级（含未匹配流水和未分摊推广费） |
| dateBasis | `ORDER_DATE` / `SETTLEMENT_DATE`（FR-016） |
| orderCount, costMissingCount | |
| income, estimatedProfit, actualProfit | |
| combinedProfit | Σ（订单已对账 ? actualProfit : estimatedProfit），不含成本缺失订单（006 research R5） |
| settledOrderCount, settledIncome | actualProfit 有值的订单数和成交额，供看板显示「已结算占比」 |
| promoPendingCount | `promoPending = true` 的订单数，供看板提示「推广费待更新」 |
| byFeeKind | JSON：{feeKind: {estimated, actual, combined}}，供差异报告和看板费用拆解使用（FR-019）；combined 对已对账订单取 ACTUAL 行，其余取 ESTIMATED 行 |
| costCoverage | Ratio：有成本订单的成交额 ÷ 总成交额 |

索引：`(tenantId, runId, dateBasis, bizDate)`、`(tenantId, runId, dateBasis, productId, bizDate)`（006 research R13）。

### C9. ProductBreakeven
| 字段 | 说明 |
|---|---|
| tenantId, storeId, runId, productId, windowDays, asOfDate | |
| income, prePromoProfit, prePromoMargin | Σ汇总与比率（R8） |
| breakevenRoi | Ratio?；利润率 ≤ 0 时为空 |
| flag | `OK` / `LOSS_WITHOUT_PROMO` / `INSUFFICIENT_DATA` |
| effectiveWindowDays | 实际使用的窗口天数（可能被扩到 30 天） |
| skuDetail | JSON：各 SKU 的 income、prePromoProfit、margin |

### C10. PlanProfitability
| 字段 | 说明 |
|---|---|
| tenantId, storeId, runId, planId, windowDays, asOfDate | |
| spend, gmv, actualRoi? | spend = 0 时 actualRoi 为空 |
| breakevenRoi? | 计划级加权结果（R8、FR-013） |
| verdict | `PROFIT` / `NEAR_BREAKEVEN` / `LOSS` / `NO_SPEND` / `SPEND_NO_SALES` / `UNKNOWN` |
| estimatedLoss? | 仅 LOSS 或 SPEND_NO_SALES 时有值 |
| suggestedMinRoi? | 仅 LOSS 且 lossWithoutPromo = false 时有值 |
| lossWithoutPromo | boolean；计划所推商品的加权推广前利润率 ≤ 0 时为 true，此时 breakevenRoi 为空，看板显示「不推广也亏损」 |
| lossPer100? | 每花 100 元推广费的估算亏损 = estimatedLoss ÷ spend × 100；仅 LOSS 或 SPEND_NO_SALES 时有值 |
| productDetail | JSON：`[{productId, spend, gmv, gmvShare, breakevenRoi?, flag}]`，计划所推各商品的明细，gmvShare 之和为 1；供 006 看板展开计划（006 FR-011） |

---

## D. 枚举

- **FeeKind**：`INCOME`、`GOODS_COST`、`TECH_SERVICE`、`COMMISSION`、`SHIPPING_INSURANCE`、`WAYBILL`、`PACKAGING`、`PROMO`、`REFUND_LOSS_EST`、`REFUND_REVERSAL`、`OTHER`
- **RefundType**：`BEFORE_SHIP`、`REFUND_ONLY`、`RETURN_REFUND`、`PARTIAL`
- **ProfitStatus**：`ESTIMATED`、`PENDING_SETTLEMENT`、`ACTUAL`、`REVERSED`

## E. 状态机（FR-018）

```text
ESTIMATED ──确认收货──▶ PENDING_SETTLEMENT ──账单对账──▶ ACTUAL
    │                        │                          │
    └────────退款────────────┴────────售后退款───────────┴──▶ REVERSED
```

- 每次状态变化都写一条 OrderProfitEvent。
- 不允许 ESTIMATED 直接变为 ACTUAL：账单先于确认收货到达时，对账依次经过 PENDING_SETTLEMENT → ACTUAL，写两条事件。
- 部分退款（PARTIAL）不改变状态，只冲回金额，并记录事件。
- 状态和金额都由 `computeOrder` 根据输入重新推导（research R15）。重算得到的状态与原状态不同时写事件，reason 记为 `recalc`；
  这类由输入变化引起的状态回退（如退款撤销后 REVERSED → ACTUAL）不经过 `transition()` 校验。
- 进入 REVERSED 后若再出现账单流水（如退款后的平台费用返还），只更新金额，状态不变。

## F. 计算规则摘要

| 项 | 预估 | 实际 | 冲回（按 RefundType） |
|---|---|---|---|
| INCOME | sellerIncome | 账单收入流水 | 全额退款冲回全部；PARTIAL 冲回 refundAmount |
| GOODS_COST | unitCost × qty | 同左 | 冲回：BEFORE_SHIP 全部；RETURN_REFUND 按 ratio 比例（货已退回）；REFUND_ONLY 不冲回 |
| TECH_SERVICE / COMMISSION / SHIPPING_INSURANCE | FeeRule | 账单实扣 | 以账单返还为准 |
| WAYBILL | 每单一票 | 同左 | BEFORE_SHIP 冲回，其他不冲回 |
| PACKAGING | 按件 | 同左 | BEFORE_SHIP 冲回，其他不冲回 |
| PROMO | 商品当日花费 × 订单收入 ÷ 商品当日收入，最大余数法 | 同左 | 不冲回 |
| REFUND_LOSS_EST | 退款率 × (预估的退款损失) | 订单发生实际退款后移除 | — |

- **退款率**：商品近 30 天退款订单数 ÷ 订单数；样本少于 30 单时用店铺整体退款率（FR-006）。
- **预估售后损耗**：退款率 × 发生「仅退款」时的单笔增量损失。增量损失 = 成交收入 − 可退还的平台费
  （M0 校准）。商品成本、面单和包材已经在订单利润中扣除，这里不重复计算。之所以按「仅退款」估算，是因为它的口径最保守。
- **推广前利润**：不含 PROMO 的所有项之和，含 REFUND_LOSS_EST。
- **合计过滤**：`costMissing = true` 的订单不进入 ProfitDaily 的利润合计，但计入 orderCount 和 costMissingCount。

## G. 校验规则

- 引擎入口使用 zod schema 校验全部输入；缺字段时抛 `ProfitInputError { entity, field, recordId }`（宪章原则 IV）。
- quantity ≥ 1；unitCost ≥ 0；returnRecoveryRatio ∈ [0,1]；FeeRule.value ≥ 0。
- 同一 (runId, orderId) 只能有一条 OrderProfit；输入去重依赖上游唯一键（FR-022）。
- 同一订单同一 feeKind 同一 basis 只能有一条 OrderProfitComponent。

---

## H. 实现说明（2026-09-27，005 接入段落地时确定）

- **OrderProfit** 另存 `orderNo`、`productId`、`skuId`、`merchantCode`（冗余自订单，供汇总和查询）和 `settlementBizDate`（该订单账单流水中最晚的发生日，对账后才有值，SETTLEMENT_DATE 口径按它归日）。
- **OrderProfitEvent** 另存 `storeId`、`orderId`、`runId`，按订单查询历史，跨 run 保留；订单第一次计算时写一条 `fromStatus = null`、reason = `created` 的事件。
- **ProfitDaily** 另存 `costedIncome`（有成本订单的成交额），多日、多店合计后重新相除得到覆盖率和利润率（006 FR-025）。productId 为空的行只放店铺层面的项（未分摊推广费计入预估、实际、综合；未匹配流水计入实际、综合），店铺合计 = 当天全部行之和（006 research R13）。
- **UnallocatedPromo** 不带 runId：它只取决于推广和订单输入，与 run 无关。
- **退款率**（F 节）：统计窗口为订单下单日之前 30 天 `[d-30, d)`，保证重算结果与重算时间无关。
- **推广报表是否已同步**（C3 promoPending）：该店铺有成功入库的 PROMO 批次覆盖这一天（插件上报的日期范围或内容覆盖范围）。
- **退款冲回的参数快照**：`returnRecoveryRatio` 只在退货退款时记录，改可回收比例时其他退款订单的结果（含快照）不变（FR-020）。

## I. 平台通用化（009）

- **平台和店铺类型**：来自店铺绑定；`profitPlatform(platform, shopType)` 返回该平台、该店铺类型的口径（费率默认值、可退还的平台费类型、账单类型映射）。拼多多口径不变；淘宝（淘宝店、天猫店）的口径全部是占位值【M0 校准】：没有默认费率、账单类型一律归入未匹配流水、退款时不退还任何平台费。占位值不得在卖家可见的界面上表述为已校准。
- **一笔订单多行**（`server/src/profit/core/order-lines.ts` 的 `allocateFlowsToLines`）：
  - 利润按行（子订单）计算，每行一条 OrderProfit。
  - 账单流水带子订单号、并且能对上某一行时，直接给这一行，不分摊。
  - 其余流水：只有一行时原样给这一行（拼多多，结果与 009 前完全一致）；有多行时按各行成交收入比例分摊（最大余数法，最小单位 0.0001，与推广费分摊相同），负数按绝对值分摊后再取负；各行收入都不大于 0 时按行数平分。每条流水分到各行的金额之和严格等于原金额。
  - 按单收取的费用（`FIXED_PER_ORDER` 的费率规则、每单一票的面单）也按各行成交收入的同一比例分到行。
- **费用项名称**：查询接口的费用项带 `feeLabel`，按店铺的「平台 + 店铺类型」显示（目前各平台都用通用名称）；详见 006 contracts/dashboard-api.md。

