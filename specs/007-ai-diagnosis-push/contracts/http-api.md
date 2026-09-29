# Contract: 体检与推送 HTTP 接口

由 `web/` 的 Route Handler 实现。鉴权沿用 006 `requireDashboardScope` 的会话与店铺归属规则：
用户会话必需（运营方会话、未登录 → 401）；storeId 不属于本租户或不是 ACTIVE → 404；
runId 属于其他租户 → 404，与不存在的 runId 响应相同。写接口校验 Origin（001 R1）。
错误格式：`{ "error": { "code": "...", "message": "..." } }`。

## 1. 体检

### `POST /api/diagnosis/runs`
权限 `aiDiagnosis.run`。body：`{ "storeIds": ["..."] | "all", "days": 7 | 30 }`。

| 情况 | 响应 |
|---|---|
| 已入队 | `202 { "runId": "...", "status": "QUEUED" }` |
| 本租户已有进行中的体检 | `200 { "runId": "<进行中的 runId>", "status": "...", "existing": true }`（不扣次数） |
| 本月次数已用完 | `429 { "error": { "code": "QUOTA_EXCEEDED", "message": "...", "resetAt": "YYYY-MM-DD" } }` |
| days 超过套餐可查看天数 | `400 VALIDATION` |

### `POST /api/diagnosis/intent`
权限 `aiDiagnosis.run`。body：`{ "text": "帮我体检", "storeIds": [...] | "all" }`（text ≤ 200 字）。
- 识别为体检意图（research R9）→ 与 `POST /api/diagnosis/runs`（days = 7）相同
- 否则 → `200 { "reply": "问数助手将在后续版本提供，目前支持一键体检" }`

### `GET /api/diagnosis/runs?page=`
权限 `aiDiagnosis.read`。返回本租户的体检历史，按时间倒序：`{runId, trigger, storeNames[], period, status, generator, createdAt}`。
（009）每项另有 `stores[{name, platformLabel}]`（店铺名和平台显示名：拼多多 / 淘宝 / 天猫；已删除的店铺为 `{name: "已删除的店铺", platformLabel: ""}`）。页面在所列店铺来自不止一个平台时写成「店铺名（平台）」。

### `GET /api/diagnosis/runs/:runId`
权限 `aiDiagnosis.read`。
- 进行中：`{ status, startedAt }`
- 完成：`{ status: "DONE", report, findings（含 Fact 的 text，不含 raw 以外的内部字段）, generator, templateReason?, rebuildingStoreNames[], period }`；（009）另有 `storeNames[]` 和 `stores[{name, platformLabel}]`（报告的店铺小节按它标出平台）
- 失败：`{ status: "FAILED", message }`
- **不返回** aliasMap、validationLog、provider 的 token 用量

## 2. 推送设置

### `GET /api/push/config`
权限 `push.read`。`{ configured, webhookMasked?, enabled: {report, daily, weeklyAuto, notice}, lastTest?, lastSend?, version }`。
**任何角色都拿不到完整地址。**

### `PUT /api/push/config`
权限 `push.configure`。body：`{ webhookUrl?, enabled?: {...}, expectedVersion? }`。
- webhookUrl 不符合 data-model §7 → `400 VALIDATION`，message「请填写企业微信群机器人的 Webhook 地址」
- version 不一致 → `409 CONFLICT`
- 响应同 GET（只含脱敏地址）

### `DELETE /api/push/config`
权限 `push.configure`。删除 Webhook，未发送的 PushMessage 一并取消。

### `POST /api/push/test`
权限 `push.configure`。同步发送一条测试消息（type = TEST，不去重），返回 `{ ok, error? }`，并更新 lastTest。
每个租户每分钟最多 3 次，超出 `429`。

## 3. 负向测试清单

| 用例 | 期望 |
|---|---|
| 其他租户的 runId | 404，与不存在的 runId 响应逐字节一致 |
| storeIds 含其他租户或非 ACTIVE 的店铺 | 404 |
| VIEWER 调用 PUT / DELETE /api/push/config、POST /api/push/test | 403 |
| 运营方会话、未登录 | 401 |
| 任何接口的响应、错误信息 | 不包含完整 Webhook 地址（SC-006） |
