# costs — 成本表与卖家费用配置（004）

商品成本（Excel 模板导入 + 在线调价/修正/删除）和面单、包材赠品、退货可回收比例。规格见 `specs/004-cost-table/`。
成本匹配规则只有一份，在 005 的 `profit/core/match-cost.ts`：商家编码 > SKU ID > 商品 ID，同一级里本店记录优先于共用记录，取生效日期 ≤ 下单时间中最晚的一条。

## 模块边界

| 目录 | 内容 |
|---|---|
| `core/` | 纯函数：单元格解析、成本键与范围、预览判定、受影响日期、卖家文案、模板列名契约、费用配置新行 |
| `repo/` | 成本记录、变更历史（第一个参数都是 `TenantScope`） |
| `services/` | 模板、导入、成本记录、缺成本清单、费用配置；写接口都先校验 `canManageCosts` |
| `jobs/` | 队列 `costs`：预览、提交、过期清理；`cost-events`：SKU 目录刷新、store/tenant purge |

## 模板格式契约

工作表名和列名是固定契约，见 `specs/004-cost-table/contracts/template-format.md` 与 `core/template-columns.ts`，两处必须同时修改。
解析只按列名识别，不依赖列顺序，未知列一律丢弃；「单件成本」为空的行跳过。文件读完即删，不保存原件。

## 生效日期规则（FR-009，research R3）

| 情况 | 生效日期 | 预览中的说明 |
|---|---|---|
| 填了日期 | 按填写的日期 | 按填写的日期 |
| 没填，这个键在该范围下从未有过成本 | 1970-01-01（适用全部历史） | 适用全部历史 |
| 没填，已有成本，且与当前生效成本不同 | 导入当天（预览时算好，跨天确认也不变） | 今天调价 |
| 没填，已有成本，且与当前生效成本相同 | 不新建记录 | 未变 |

## 调价与修正

- **调价**：从某天起按新成本计算，新建一条记录，之前的订单不受影响。
- **修正**：直接改原记录（带 `expectedVersion`），它生效期间的历史订单都会重算。模板中填的日期与已有记录相同，也等于修正那条记录（预览中标为「变更」）。
- **删除**：该记录生效期间的订单改用前一条记录；没有前一条则为成本缺失。删除前 `impact` 用 005 的 `matchCost` 统计会变化的订单数。

## 事件中受影响日期（contracts/events.md）

`cost.changed` 的 `effectiveFrom`：新增取新日期；修正取新旧日期中较早的；删除取原日期；一批取最小值。
所有键属于同一店铺时带 `storeId`，有共用记录时不带（影响该租户所有店铺）。一次导入只发一条。
`config.changed` 的 `fields` 只列出实际变化的字段（只改可回收比例时 005 只需重算退货退款订单）。
所有事件都在业务事务中写入共享 outbox（`shared/outbox.ts`），由 worker 的发布循环发出。

## 替身（上线前替换，004 T045）

- `AllowAllPermissionChecker`：001 落地后换成按角色判断
- `EmptyMissingCostProvider`：005 `missingCostSkus` 实现后替换
- 身份与店铺来自 003 的 `DevSessionResolver`、`InMemoryStoreBindingLookup`
