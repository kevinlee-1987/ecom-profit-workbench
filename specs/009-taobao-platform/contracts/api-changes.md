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
- 这家店已有有效绑定、但类型不同时，返回 409 `SHOP_TYPE_CHANGED`，message 为「店铺类型已变化，请先在网页上解绑原来的店，再重新绑定」（data-model A1）。解绑后可以正常绑定。
- 其他响应不变：200、409 `BOUND_TO_OTHER_TENANT`、409 `TRANSFER_COOLDOWN`、403 `PLAN_LIMIT`、429、403 `DEVICE_REQUIRED`。

`POST /api/stores/transfer`、运营后台 `POST /api/admin/store-transfers`：`platform` 放宽同上；转移时带上 `shopType`。

`GET /api/stores` 每项新增：

```json
{ "shopType": "TAOBAO" | "TMALL" | null, "platformLabel": "拼多多" | "淘宝" | "天猫" }
```

`platformLabel` 是显示名：拼多多店为「拼多多」，淘宝平台的店按店铺类型显示「淘宝」或「天猫」。

事件 `store.transferred`、`store.bound`：payload 新增 `platform`、`shopType`。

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

所有看板和利润查询接口新增可选参数 `platform=ALL|PDD|TAOBAO`（默认 `ALL`）：
- 与 `stores` 取交集。
- 取交集后为空时，返回空结果和提示，不报错。

响应中凡是按店铺拆分的行，新增 `platformLabel`。费用项新增 `feeLabel`：按订单所在店铺的「平台 + 店铺类型」显示。

订单追溯 `GET /api/profit/orders/:storeId/:orderNo`：返回这笔订单的所有行（`lines[]`，每行一个 lineNo），拼多多只有一行。

## 4. 体检与推送（007）

- 报告的店铺小节新增 `platformLabel`。
- 每日摘要、同步过期推送的文案不再写死「拼多多」，按店铺的平台显示。
