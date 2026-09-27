# profit — 利润引擎（005）

订单预估利润 → 结算后按账单对账为实际利润 → 退款冲回，以及商品保本 ROI 和推广计划盈亏判定。
规格见 `specs/005-profit-engine/`。

## 模块边界

| 目录 | 内容 | 约束 |
|---|---|---|
| `core/` | 纯函数：`computeOrder`（唯一入口）、`estimateOrder`、`matchCost`、`resolveFeeRules`、`allocatePromo`、`applyRefund`、`reconcileOrder`、`productBreakeven`、`planVerdict`、状态机 | 不访问数据库、队列和系统时钟；金额只用 `shared/decimal`，禁止 number |
| `repo/`、`jobs/`、`services/` | 持久化、队列编排、读接口（接入段，依赖 001/003/004 的表） | 第一个参数都是 `TenantScope` |
| `../adapters/pdd/` | 拼多多特有的映射和默认值 | 业务核心只认 `FeeKind` / `RefundType` 枚举，不认平台原始字段 |

`computeOrder` 每次都从输入整体推导：预估 → 加推广份额 → 退款冲回 → 账单对账。结果与订单当前状态无关（research R15）。

## M0 校准点

以下文件里的数值和映射都是 M0 前的占位值，标注了【M0 校准】。拿到 M0 卖家的真实账单和订单报表后，只改这几个文件和对应的 fixture，不动 `core/`：

| 文件 | 内容 | 现在的占位值 |
|---|---|---|
| `adapters/pdd/fee-defaults.ts` | 平台费用默认规则、退款时可退还的平台费类型 | 技术服务费 0.6%、类目扣点 0、运费险 0；可退还：技术服务费、类目扣点 |
| `adapters/pdd/bill-type-map.ts` | 账单原始类型 → FeeKind | 交易收入、技术服务费、类目扣点、运费险等几个常见名称 |
| `adapters/pdd/refund-type-map.ts` | 原始退款状态 → RefundType | 发货前退款、仅退款、退货退款、部分退款 |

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
