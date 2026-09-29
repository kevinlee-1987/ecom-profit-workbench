# profit — 利润引擎（005）

订单预估利润 → 结算后按账单对账为实际利润 → 退款冲回，以及商品保本 ROI 和推广计划盈亏判定。
规格见 `specs/005-profit-engine/`。

## 模块边界

| 目录 | 内容 | 约束 |
|---|---|---|
| `core/` | 纯函数：`computeOrder`（唯一入口）、`estimateOrder`、`matchCost`、`resolveFeeRules`、`allocatePromo`、`applyRefund`、`reconcileOrder`、`productBreakeven`、`planVerdict`、状态机 | 不访问数据库、队列和系统时钟；金额只用 `shared/decimal`，禁止 number |
| `repo/`、`jobs/`、`services/` | 持久化、队列编排、读接口（接入段，依赖 001/003/004 的表） | 第一个参数都是 `TenantScope` |
| `../adapters/pdd/` | 拼多多特有的映射和默认值 | 业务核心只认 `FeeKind` / `RefundType` 枚举，不认平台原始字段 |
| `platforms.ts`（009） | `profitPlatform(platform, shopType)`：从服务端平台注册表 `../platforms/` 按「平台 + 店铺类型」取费率默认值、可退还的平台费类型、账单类型映射 | 平台和店铺类型一律来自店铺绑定（`jobs/guard.ts`），不从订单推断；不写平台 if-else |
| `core/order-lines.ts`（009） | `allocateFlowsToLines`、`shareOfOrder`：一笔订单多行（子订单）时，把账单流水和按单收取的费用分到各行 | 纯函数；各行之和严格等于原金额 |

`computeOrder` 每次都从输入整体推导：预估 → 加推广份额 → 退款冲回 → 账单对账。结果与订单当前状态无关（research R15）。

## M0 校准点

以下文件里的数值和映射都是 M0 前的占位值，标注了【M0 校准】。拿到 M0 卖家的真实账单和订单报表后，只改这几个文件和对应的 fixture，不动 `core/`：

| 文件 | 内容 | 现在的占位值 |
|---|---|---|
| `adapters/pdd/fee-defaults.ts` | 平台费用默认规则、退款时可退还的平台费类型 | 技术服务费 0.6%、类目扣点 0、运费险 0；可退还：技术服务费、类目扣点 |
| `adapters/pdd/bill-type-map.ts` | 账单原始类型 → FeeKind | 交易收入、技术服务费、类目扣点、运费险等几个常见名称 |
| `adapters/pdd/refund-type-map.ts` | 原始退款状态 → RefundType | 发货前退款、仅退款、退货退款、部分退款 |
| `../platforms/taobao.ts`（009） | 淘宝平台（淘宝店、天猫店）的利润口径 | 没有默认费率；账单类型一律归入未匹配流水；退款时不退还任何平台费；费用项用通用名称 |

校准完成后，把 `PDD_FEE_DEFAULTS_CALIBRATED` 改为 `true`。在此之前，费用项的 `params.calibrated` 为 `"false"`，界面不得把这些值表述为已校准（宪章 2.0.0 原则 VI）。

## 金样本（`tests/golden/m0.test.ts`）

样本放在仓库根目录的 `m0-validation/samples/<卖家代号>/`，**必须脱敏，不进 git**。每个卖家一个目录，包含两个文件：

**inputs.json**

```json
{
  "orders":      [ { "id": "...", "tenantId": "t1", "storeId": "s1", "platform": "PDD", "orderNo": "...", "orderedAt": "...", "paidAt": "...",
                     "productId": "...", "skuId": "...", "merchantCode": "...", "quantity": 1, "sellerIncome": "39.90", "province": "浙江省" } ],
  "costs":       [ { "id": "...", "tenantId": "t1", "storeId": null, "keyType": "MERCHANT_CODE", "keyValue": "...", "unitCost": "12.30", "effectiveFrom": "..." } ],
  "feeRules":    [ ],
  "sellerFee":   [ { "id": "...", "storeId": "s1", "productId": null, "waybillPerOrder": "2.50", "packagingPerUnit": "0.80", "returnRecoveryRatio": "1", "effectiveFrom": "..." } ],
  "promoShares": { "<orderNo>": "3.21" },
  "refundStats": { "<productId>": { "productRate": "0.05", "productSample": 120, "storeRate": "0.06" } },
  "billFlows":   [ { "id": "...", "tenantId": "t1", "storeId": "s1", "platform": "PDD", "flowNo": "...", "orderNo": "...", "rawType": "技术服务费", "feeKind": "TECH_SERVICE", "amount": "-0.24", "occurredAt": "..." } ]
}
```

字段与 `core/schemas.ts` 一致，金额一律用字符串。`feeRules`、`promoShares`、`billFlows` 可以省略。

**expected.json**

```json
{
  "orders": { "<orderNo>": "5.43" },
  "monthTotal": "12345.67",
  "settlementNet": { "<orderNo>": "38.72" }
}
```

- `orders`：卖家在 Excel 模板里认可的每单预估利润
- `monthTotal`：店铺月合计（不含成本缺失的订单）
- `settlementNet`（可选）：平台账单上每笔已结算订单的结算净额

断言：月合计差异 ≤ 1%，逐单差异 ≤ 0.01 元的订单占比 ≥ 99%（SC-001）；平台结算净额逐单一致（SC-002）。
目录下没有样本时测试打印 `SKIPPED: no M0 samples` 并通过。

## 接入段（repo / jobs / services）

**只有一条计算路径**：任何变化（订单、推广、账单、成本、配置、重建）都只负责找出受影响的**日期**，然后 `jobs/recompute.ts` 把这些天的全部订单整体重算：

1. `repo/inputs.repo.ts` 读取这些天的订单和全部输入（成本、费率 = 平台默认值 + 租户覆盖、卖家费用、退款率、账单流水、推广日数据）。
   （009）租户覆盖只取这家店所在平台、且店铺类型为空或与这家店相同的；一笔订单有多行时，账单流水按各行成交收入比例分到行（流水带子订单号并能对上某一行时直接给这一行），按单收取的费用也按同一比例分到行
2. 第 1 遍不带推广费计算，得到每笔订单当前口径的成交收入
3. 推广报表已同步的日期（有成功的 PROMO 批次覆盖这一天）：按 (商品, 日) 把花费按收入比例分摊；没有订单的花费写入 UnallocatedPromo
4. 第 2 遍带上推广份额计算；`repo/order-profit.repo.ts` 只写入结果有变化的订单（calcVersion 加 1），状态或利润变化时写 OrderProfitEvent
5. 重新汇总受影响的下单日和结算日（`aggregate-daily.ts`，两种口径），再算保本 ROI（`breakeven.ts`）

以「天」为单位，是为了让同一 (商品, 日) 的推广分摊始终基于当天全部订单；结果没变的订单不会写库，所以「只重算受影响的订单」（FR-020）体现在 calcVersion 上。

| 事件 | 任务 |
|---|---|
| `ingest.completed` ORDER / PROMO / BILL | `recalc-orders` / `allocate-promo` / `reconcile`（对账同时维护 UnmatchedBillFlow） |
| `cost.changed` | 按三级键找出受影响订单的日期 → `recalc-orders`；共用键影响该租户所有店铺 |
| `config.changed` | 该店铺（或该商品）从 effectiveFrom 起的订单 → `recalc-orders`；只改可回收比例时只取退货退款订单 |
| `rebuild.requested` | `full-rebuild`：新 run 中重算全部日期，完成后原子切换，旧 run 由 `cleanup-runs` 删除 |

每个任务先过租户守卫（`guard.ts`）、再拿店铺锁（拿不到就推迟 5–30 秒），日志 `profit.job {jobName, tenantId, storeId, durationMs, ordersTouched, outcome}`。

### 口径说明（实现时确定）

- 退款率的统计窗口是订单**下单日之前 30 天** `[d-30, d)`，让重算结果只取决于输入、与重算时间无关
- ProfitDaily 中 productId 为空的行**只放店铺层面的项**（未分摊推广费、未匹配流水），店铺合计 = 当天全部行之和；利润率的分母是「计入利润的成交额」（costedIncome，不含成本缺失订单）
- SETTLEMENT_DATE 口径只含已对账订单，按结算日（该订单账单流水最晚的发生日）归日
- 全量重建总是重算该店铺的全部日期（请求的日期范围只记录在 run 上）：新 run 必须完整才能整体切换
- 保本 ROI 每天 00:30 为所有店铺重算一次（统计期「截止到昨天」每天前移），另外每次重算任务结束时也会更新
- （009）费率取值优先级：店铺 + 类目 > 店铺 > 店铺类型 + 类目 > 店铺类型 > 类目 > 租户通用 > 默认值（`core/fee-rules.ts`）；FeeRule 的 `shopType` 为空表示对这个平台的所有店铺类型生效
- （009）利润按订单行计算：Order 与 OrderProfit 都带 `lineNo`（拼多多为空字符串，一单一行，结果与 009 前一致）；订单追溯返回 `lines[]`，顶层字段为第一行；订单列表和订单追溯的费用项带 `feeLabel`
