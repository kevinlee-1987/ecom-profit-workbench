# Contract: 008 运营后台接口

实现位置：`web/app/api/admin/llm-providers/**`、`web/app/api/admin/plans/**`。全部用 `withOperator` 包装（已完成 TOTP 的 `op_sid` 会话）。
错误统一返回 `{error:{code,message}}`（沿用 001）。所有写操作的请求体都带 `reason`（1–200 字）和 `expectedVersion`。

## 1. 模型配置

### 返回的模型对象（任何接口都不返回密钥明文或密文）

```json
{ "id": "…", "name": "DeepSeek", "baseUrl": "https://api.deepseek.com/v1", "model": "deepseek-chat",
  "apiKeyMasked": "sk-1****9f0e", "position": 0, "enabled": true, "updatedAt": "…" }
```

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/llm-providers` | `{source: "DB" \| "ENV", version, items: 模型[], env: [{name, baseUrl, model, hasKey}]}`。`source = ENV` 时 `items` 为空、`env` 列出部署配置中的模型（不含密钥）；`version` 为 0 表示尚未保存过 |
| POST | `/api/admin/llm-providers` | 新增：`{name, baseUrl, model, apiKey, enabled, expectedVersion, reason, confirmNoProvider?}` → `{version, item}`；新模型排在最后 |
| PUT | `/api/admin/llm-providers/:id` | 修改：`{name?, baseUrl?, model?, apiKey?, enabled?, expectedVersion, reason, confirmNoProvider?}`；不带 `apiKey` 时保留原密钥；改了 `baseUrl`（规范化后与原地址不同）时必须同时带 `apiKey` |
| DELETE | `/api/admin/llm-providers/:id` | 删除：请求体 `{expectedVersion, reason, confirmNoProvider?}` |
| PUT | `/api/admin/llm-providers/order` | 排序：`{ids: string[], expectedVersion, reason}`，`ids` 必须恰好是全部模型 id |
| POST | `/api/admin/llm-providers/test` | 测试连接：`{id}`（已保存的模型）或 `{draft: {baseUrl, model, apiKey?, id?}}`（编辑中；带 `id` 且没有 `apiKey` 时用原密钥，但地址必须与已保存的相同）→ `{ok, ms, error?}`，`error` 为中文提示。每次测试写一条 `platform.llm.test` 审计（只记主机名和结果） |

错误：

| 状态 | code | 场景 |
|---|---|---|
| 400 | `VALIDATION` | 字段缺失或超长；原因为空 |
| 400 | `URL_NOT_ALLOWED` | 接口地址不是公网 https 域名（http、IP、localhost、内网、非默认端口、带用户名密码） |
| 400 | `KEY_REQUIRED` | 修改或测试时改了接口地址却沿用原密钥（防止把已保存的密钥发到新地址）；message 为「修改接口地址后请重新填写密钥」 |
| 404 | `NOT_FOUND` | 模型不存在 |
| 409 | `NAME_TAKEN` | 名称重复 |
| 409 | `CONFIG_CONFLICT` | `expectedVersion` 与当前版本不一致 |
| 409 | `NEEDS_CONFIRM` | 操作后没有任何启用的模型，且没有带 `confirmNoProvider: true`；message 为「没有可用的模型，体检将全部改用模板报告（不扣次数）」 |
| 429 | `RATE_LIMITED` | 测试连接超过每位运营方每分钟 10 次 |

测试连接的 `error` 提示（不含地址参数和密钥）：

| LlmError code | 提示 |
|---|---|
| CONFIG | 请求被拒绝，请检查密钥和模型名 |
| TIMEOUT | 超时（25 秒内没有响应） |
| NETWORK | 无法连接到接口地址 |
| RATE_LIMIT | 模型服务限流，请稍后再试 |
| SERVER | 模型服务出错 |
| BAD_RESPONSE | 返回格式不符合要求（需要兼容 OpenAI 的对话接口并支持 JSON 输出） |
| URL_BLOCKED | 接口地址解析到了内网或保留地址，已拒绝 |

## 2. 套餐配置

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/plans` | `{version, items: [{code, name, limits, tenantCount}]}`；`tenantCount` 为当前生效套餐是它的租户数 |
| PUT | `/api/admin/plans/:code` | `{name, limits, expectedVersion, reason, dryRun?}`。`dryRun: true` 只返回 `{overLimitTenants}`（按新店铺上限将有店铺暂停同步的租户数），不保存；正式保存返回 `{version, item, overLimitTenants, paused, resumed}`。只有店铺上限变化时才对该套餐的租户执行「超限暂停 / 恢复」并写 `plan.changed`（逐个租户小事务，单个失败只告警 `PLAN_ENFORCE_FAILED`）；只改名称或其他额度时 `paused`、`resumed` 为 0 |

`limits` 的取值范围见 data-model 第 3 节；不合法时返回 400 `VALIDATION`，message 指明字段（如「可查看天数必须是 1–400 的整数或不限」）。
`code` 不是 5 个套餐之一时返回 404。

## 3. 负向测试清单（每个接口、每个方法）

| 请求方 | 期望 |
|---|---|
| 未登录 | 401 |
| 卖家会话（`sid`） | 401 |
| 插件设备令牌（Bearer） | 401 |
| 运营方未完成 TOTP 的会话 | 401 `TOTP_REQUIRED` |
| 任何响应、日志、告警、审计中搜索测试用密钥明文 | 0 次（SC-003） |

仿照 007 的隔离扫描测试：扫描 `app/api/admin/llm-providers/**`、`app/api/admin/plans/**` 的全部路由方法，每个都要在用例表中登记。
