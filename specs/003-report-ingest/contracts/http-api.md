# Contract: 上传与状态接口

实现位置：`web/app/api/ingest/**` 和 `web/app/api/admin/ingest/**` 下的 Route Handler（research R13）。
所有接口都要求登录，`tenantId` 取自服务端会话；`storeId` 不属于该租户时返回 `404`。

## POST /api/ingest/uploads — 插件上传报表

`multipart/form-data`：

| 字段 | 必填 | 说明 |
|---|---|---|
| `file` | ✓ | CSV 或 XLSX，≤ 50 MB |
| `storeId` | ✓ | 系统内的店铺 ID |
| `kind` | ✓ | `ORDER` / `BILL` / `PROMO` / `PRODUCT` |
| `platform` | | （009）`PDD` / `TAOBAO`；与店铺绑定的平台不一致时返回 409 `PLATFORM_MISMATCH`；不带时按绑定的平台处理（兼容旧版插件） |
| `subKind` | | BILL：`FUND_DETAIL` / `RECONCILIATION`；PROMO：`FULL_SITE` / `SEARCH` / `SCENE`（拼多多）。（009）按店铺所在平台的注册表 `subKinds` 校验 |
| `rangeFrom`, `rangeTo` | ✓ | 插件请求导出的日期范围（YYYY-MM-DD）；空报表时作为覆盖范围 |
| `downloadedAt` | ✓ | ISO 时间；报表中没有导出时间时用它代替 |
| `platformStoreId` | ✓ | 插件在后台识别到的平台店铺 ID |
| `pluginVersion` | ✓ | |

响应：

| 状态码 | body | 含义 |
|---|---|---|
| `202` | `{ "batchId": "...", "status": "RECEIVED" }` | 已接收，排队处理 |
| `200` | `{ "batchId": "<已有批次>", "status": "DUPLICATE" }` | 内容与已成功的批次完全相同 |
| `400` | `{ "error": { "code": "VALIDATION", ... } }` | 缺字段、kind 非法、文件类型不支持 |
| `404` | `NOT_FOUND` | storeId 不属于当前租户 |
| `409` | `PLATFORM_MISMATCH` | （009）上传带的 platform 与该店铺绑定的平台不一致 |
| `409` | `STORE_BINDING_MISMATCH` | platformStoreId 与该店铺绑定的平台店铺不一致 |
| `413` | `FILE_TOO_LARGE` | |
| `429` | `QUOTA_EXCEEDED`，带 `retryAfterSec` | 配额不足 |

个人信息检查在队列中进行，所以「被拒收」要通过查询批次状态才能看到（插件轮询批次接口）。

## GET /api/ingest/batches/:batchId

```json
{
  "batchId": "...", "storeId": "...", "kind": "ORDER", "subKind": null,
  "status": "PARTIAL", "rowCount": 1290, "okCount": 1284, "errorCount": 6,
  "coverageFrom": "2026-09-22", "coverageTo": "2026-09-22",
  "unknownColumns": ["新列A"],
  "failure": null,
  "sellerMessage": "订单报表同步成功 1,284 条，6 条数据异常已跳过",
  "receivedAt": "...", "finishedAt": "..."
}
```

`sellerMessage` 是给卖家看的中文说明，根据 status 和 failure.code 生成（SC-007）。各 code 对应的文案：

| code | 文案 |
|---|---|
| `PII_DETECTED` | 上传包含买家个人信息，已拒收，请更新插件 |
| `STORE_MISMATCH` | 报表不属于当前店铺，已拒收 |
| `MISSING_COLUMNS` | {报表名}格式已变化，正在适配，请稍后 |
| `ROW_ERROR_RATE` | {报表名}异常数据过多，已暂停入库，我们会尽快处理 |
| `UNREADABLE` | 文件无法读取，请重新同步 |
| `INTERNAL` | 处理失败，系统会自动重试 |

## GET /api/ingest/batches/:batchId/errors?page=

返回行级错误列表 `{ rowNumber, field, rawValue, reason }[]`，外加总数（FR-012）。

## GET /api/ingest/status?storeId=

```json
{ "items": [
  { "kind": "ORDER", "lastSuccessAt": "...", "lastResult": "SUCCEEDED", "lastCount": 1284, "sellerMessage": "..." },
  { "kind": "BILL", "lastSuccessAt": null, "lastResult": "FORMAT_MISMATCH", "lastCount": 0, "sellerMessage": "..." }
]}
```

插件用这个接口显示「上次同步时间」；006 的看板也会调用它（FR-019）。

## POST /api/admin/ingest/reparse — 运营方重新解析

只有运营方角色可以调用（角色由 001 定义；001 实现前只允许 `ADMIN_TOKEN` 环境变量鉴权，并且只在非生产环境开放）。

body：`{ "storeId", "kind", "from", "to", "reason" }`。请求里不带 tenantId：服务端按 storeId 反查所属租户后构造 TenantScope（宪章原则 II）。
每次调用都写审计日志 `{operator, storeId, tenantId, kind, from, to, reason, at}`。

响应：`202 { "reparseJobId": "..." }`

## 插件配套接口（来自 002）

`GET /api/extension/config`、`POST /api/ingest/promo-realtime`、`POST /api/extension/collect-errors`、`POST /api/extension/sync-rounds` 的完整定义见 002 contracts/server-api.md；
由本功能实现（tasks Phase 10）。
（009）collect-errors 接受可选 `platform`（缺省 `PDD`，带店铺时须与店铺平台一致），按平台合并计数；collect-errors 和 sync-rounds 的错误码新增 `RISK_CONTROL`；
config 的 `disabledKinds` 支持 `PLATFORM/KIND[:SUB]`；promo-realtime 的 `planType` 按店铺所在平台校验。详见 002 contracts/server-api.md。

## 明确不提供

网页手动上传（spec 已定 MVP 不做）；删除单个批次的接口。
