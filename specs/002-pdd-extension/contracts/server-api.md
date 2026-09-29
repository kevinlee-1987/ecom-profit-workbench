# Contract: 插件调用的服务端接口

所有请求都带 `Authorization: Bearer <deviceToken>`。服务端只根据令牌确定租户和用户（宪章原则 II）。
令牌无效时返回 401，插件清空 AuthState 并提示重新登录。

| 接口 | 归属 | 用途 |
|---|---|---|
| `GET /extension/connect`（web 页面） | 001 | 登录后通过 `chrome.runtime.sendMessage(extensionId, {type: 'DEVICE_TOKEN', token})` 把令牌交给插件（research R9） |
| `GET /api/stores` | 001 | 当前租户的店铺和绑定列表，用于刷新 StoreBindingCache |
| `POST /api/stores/bind` | 001 | 见下 |
| `POST /api/stores/transfer` | 001 | 见下 |
| `GET /api/extension/config` | 003（新增） | 远程配置 |
| `POST /api/ingest/uploads` | 003（已有） | 上传脱敏后的报表 |
| `GET /api/ingest/batches/:id` | 003（已有） | 轮询批次结果 |
| `GET /api/ingest/status?storeId=` | 003（已有） | 服务端视角的同步状态 |
| `POST /api/ingest/promo-realtime` | 003（新增） | 实时推广快照 |
| `POST /api/extension/collect-errors` | 003（新增） | 采集错误上报 |
| `POST /api/extension/sync-rounds` | 003（新增） | 每轮同步的结果统计（SC-002） |

## 绑定与转移（001 实现）

`POST /api/stores/bind` body `{platform, shopType?, platformStoreId, storeName}`：
- （009）`platform` 为 `PDD` 或 `TAOBAO`（取值来自服务端平台注册表，不认识的平台返回 400 `VALIDATION`）。
- （009）`shopType` 来自 `detectStore()`：淘宝平台必填（`TAOBAO` / `TMALL`），拼多多不能带；不符合时返回 400 `VALIDATION`。

| 响应 | 含义 |
|---|---|
| `200 {storeId, status: 'BOUND'}` | 新绑定成功；已经绑定在本租户下时同样返回 200（幂等） |
| `409 {code: 'BOUND_TO_OTHER_TENANT', canTransfer: true}` | 插件显示转移确认（US1-4） |
| `409 {code: 'TRANSFER_COOLDOWN', retryAfter}` | 7 天内已经转移过，请联系客服（research R10） |
| `409 {code: 'SHOP_TYPE_CHANGED'}` | （009）这家店已在本租户下有效绑定，但店铺类型变了（例如淘宝店升级为天猫店）：先在网页上解绑原来的店，再重新绑定（生成新的店） |
| `403 {code: 'PLAN_LIMIT'}` | 店铺数达到套餐上限（US1-3） |
| `429` | 绑定尝试过于频繁 |
| `403 {code: 'DEVICE_REQUIRED'}` | 不是插件的设备令牌（网页会话不能绑定、转移店铺：店铺 ID 必须来自卖家已登录的平台商家后台） |

`POST /api/stores/transfer` body `{platform, shopType?, platformStoreId, confirm: true}` → `200 {storeId}`（009：`shopType` 规则同 bind；转移到当前账号时新记录用这次识别到的 `shopType`；这家店已在当前账号下而类型不同时返回 409 `SHOP_TYPE_CHANGED`）。
服务端写 StoreTransferAudit，并通知原租户。

## 远程配置（003 新增）

`GET /api/extension/config` →
```json
{ "minVersion": "0.3.0",
  "disabledKinds": ["PROMO:SCENE"],
  "intervals": { "regularMinMinutes": 120, "regularMaxMinutes": 240, "promoMinutes": 60, "realtimeMinutes": 15 } }
```
插件每 6 小时拉取一次，每轮同步开始前也会用上一次的结果。版本低于 `minVersion` 时停止所有上传，并提示升级（FR-022）。
（009）`disabledKinds` 的每一项可以是 `KIND` 或 `KIND:SUB`（对所有平台生效），也可以是 `PLATFORM/KIND` 或 `PLATFORM/KIND:SUB`（只对这个平台生效，例如 `TAOBAO/PROMO`）；
服务端环境变量 `EXTENSION_DISABLED_KINDS` 按同样格式校验，平台必须是注册表中的平台。

（009）`GET /api/stores` 每项新增 `shopType`（`TAOBAO` \| `TMALL` \| null）和 `platformLabel`；插件刷新绑定缓存时只保留插件认识的平台（`PDD`、`TAOBAO`）的 ACTIVE 店铺。

（009）`POST /api/ingest/uploads` 的表单字段新增 `platform`（插件总是带上）：与绑定的平台不一致时返回 `409 PLATFORM_MISMATCH`；不带时按绑定的平台处理（兼容旧版插件）。`subKind` 按店铺所在平台的子类校验。

## 实时推广快照（003 新增）

`POST /api/ingest/promo-realtime` body：
```json
{ "storeId": "...", "platformStoreId": "...", "capturedAt": "2026-09-23T10:15:00+08:00", "date": "2026-09-23",
  "plans": [{ "planId": "...", "planName": "...", "planType": "SEARCH", "spend": "123.45", "gmv": "456.00" }] }
```
→ `204`。platformStoreId 与绑定不一致时返回 `409 STORE_BINDING_MISMATCH`；请求体超过 1 MB 时返回 `413`。
（009）`plans[].planType` 按店铺所在平台的推广计划类型校验，不是这个平台的类型时返回 `400 VALIDATION`。
服务端只在 capturedAt 比已有值更新时才覆盖。

## 采集错误上报（003 新增）

`POST /api/extension/collect-errors` body `{platform?, storeId?, kind, step, code, pluginVersion, adapterVersion, pageMarker}` → `204`。
服务端校验 pageMarker 的长度不超过 200、只能包含路径类字符，不符合的直接丢弃，防止误传报表内容。
（009）`platform` 可选，缺省按 `PDD`（旧版插件不带）；带了店铺时必须与店铺所在平台一致，否则返回 `400 VALIDATION`。合并计数按平台分开。`code` 新增 `RISK_CONTROL`。

## 同步轮次统计（003 新增）

`POST /api/extension/sync-rounds` body `{storeId, roundId, purpose, pluginVersion, startedAt, finishedAt, items: [{kind, subKind?, outcome, code?}]}` → `204`。
`outcome ∈ {DONE, FAILED, SKIPPED_LOGIN, PAUSED_FORMAT, REJECTED, ABORTED_STORE_CHANGED}`；code 只能是已定义的错误码（009：新增 `RISK_CONTROL`）。平台从 storeId 得到，不需要上报。
服务端按 roundId 做幂等写入，并提供运营统计（成功率按店铺和日期汇总），供 M2 内测判断插件是否稳定。

## 插件对上传结果的处理（003 状态 → 插件状态）

| 003 批次状态 / 响应 | 插件状态 | 插件的动作 |
|---|---|---|
| SUCCEEDED / PARTIAL | DONE | 记录条数；PARTIAL 时面板提示有部分数据异常 |
| DUPLICATE（200） | DONE | 视为成功 |
| REJECTED_PII | REJECTED | **暂停这一类**，提示「请更新插件」，并上报错误（US2-5） |
| REJECTED_STORE_MISMATCH / 409 STORE_BINDING_MISMATCH | REJECTED | 暂停这家店的同步，刷新绑定关系 |
| 409 PLATFORM_MISMATCH（009） | FAILED | 上传的平台与绑定不一致；插件没有专门处理，按一般失败记下错误码（插件按任务所属平台上传，正常不会出现） |
| FORMAT_MISMATCH | DONE（服务端视角） | 面板显示 003 返回的 sellerMessage |
| 429 QUOTA_EXCEEDED | FAILED | 在 `retryAfterSec` 之后重试 |
| FAILED / 5xx | FAILED | 逐步加大间隔后重试 |
