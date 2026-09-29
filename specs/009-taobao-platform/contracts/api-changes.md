# Contract: 服务端接口的修改

只列出变化；未列出的接口不变。旧版插件（不带新字段）在过渡期继续可用。

## 1. 店铺（001）

`POST /api/stores/bind` body：

```json
{ "platform": "PDD" | "TAOBAO", "platformStoreId": "…", "storeName": "…", "shopType": "TAOBAO" | "TMALL" }
```

- `platform` 取值来自平台注册表；不认识的平台返回 400 `VALIDATION`。
- `shopType`：
  - 淘宝平台必填，拼多多不能带。
  - 不是该平台允许的取值时返回 400 `VALIDATION`。
- 这家店已在当前租户有有效绑定、但类型不同时，返回 409 `SHOP_TYPE_CHANGED`，message 为「店铺类型已变化，请先在网页上解绑原来的店，再重新绑定」（data-model A1）。解绑后可以正常绑定。
- 这家店在其他租户名下时，转移照常进行，新店铺记录用本次的 `shopType`（data-model A1）。
- 其他响应不变：200、409 `BOUND_TO_OTHER_TENANT`、409 `TRANSFER_COOLDOWN`、403 `PLAN_LIMIT`、429、403 `DEVICE_REQUIRED`。

`POST /api/stores/transfer`、运营后台 `POST /api/admin/store-transfers`：`platform` 放宽同上；转移时带上 `shopType`。

`GET /api/stores` 每项新增：

```json
{ "shopType": "TAOBAO" | "TMALL" | null, "platformLabel": "拼多多" | "淘宝" | "天猫" }
```

`platformLabel` 是显示名：拼多多店为「拼多多」，淘宝平台的店按店铺类型显示「淘宝」或「天猫」。

事件 `store.transferred`：payload 新增 `shopType`（`platform` 原来就有）。没有 `store.bound` 事件；绑定的审计记录 `store.bind` 的 `after` 带 `platform`、`shopType`。

运营后台新增 `GET /api/admin/store-transfers`：返回转移店铺时可选的平台（来自平台注册表）。

## 2. 上传与插件接口（003）

`POST /api/ingest/uploads` 字段新增 `platform`（可选）：
- 带了且与绑定不一致时，返回 409 `PLATFORM_MISMATCH`（FR-019）。
- 不带时按绑定的平台处理（兼容旧版插件）。
- `subKind` 的合法取值改为按平台校验（平台注册表的 `subKinds`）。

`POST /api/ingest/promo-realtime`：`plans[].planType` 按绑定平台的 `planTypes` 校验。

`POST /api/extension/collect-errors`：
- body 新增 `platform`（可选，缺省按 `PDD`）。
- `code` 新增 `RISK_CONTROL`。
- 合并计数按平台分开。

`POST /api/extension/sync-rounds`：`items[].code` 新增 `RISK_CONTROL`；平台从 storeId 得到，不需要上报。

`GET /api/extension/config`：`disabledKinds` 的每一项可以是：
- `KIND` 或 `KIND:SUB`：对所有平台生效（原格式）
- `PLATFORM/KIND` 或 `PLATFORM/KIND:SUB`：只对这个平台生效，例如 `TAOBAO/PROMO`

对应的环境变量 `EXTENSION_DISABLED_KINDS` 按同样格式校验。

## 3. 看板（006）

看板接口（多店）新增可选参数 `platform=ALL|PDD|TAOBAO`（默认 `ALL`）：
- 与 `stores` 取交集。
- 取交集后为空时，返回空结果和提示，不报错。
- 只针对单店的接口（订单列表、订单追溯、SKU、差异）以 `storeId` 为准，忽略 `platform`。

响应中凡是按店铺拆分的行，新增 `platformLabel`。订单列表和订单追溯的费用项新增 `feeLabel`：按订单所在店铺的「平台 + 店铺类型」显示。
看板页面的利润总览另有 `feeLabels`（所选店铺的平台和店铺类型相同时用它的叫法，否则用通用名称），差异面板的 `byStore` 带 `platformLabel`、`feeLabels`；`/api/profit/summary`、`/api/profit/variance` 本身不返回这两项。

订单追溯 `GET /api/profit/orders/:storeId/:orderNo`：返回这笔订单的所有行（`lines[]`，每行一个 lineNo），拼多多只有一行。

## 4. 体检与推送（007）

- 报告的店铺小节新增 `platformLabel`。
- 每日摘要、同步过期推送的文案不再写死「拼多多」，按店铺的平台显示。
