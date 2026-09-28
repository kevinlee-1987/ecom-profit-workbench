# admin-config — 运营后台：模型与套餐配置（008）

平台级配置，不属于任何租户（表没有 tenantId，登记在租户守卫的 `GLOBAL_MODELS`）。只有完成动态码验证的运营方接口能读写（`web/app/api/admin/llm-providers/**`、`web/app/api/admin/plans/**`）。规格见 `specs/008-admin-config/`。

## 模型配置

| 文件 | 作用 |
|---|---|
| `llm-providers.service.ts` | 增删改、排序、测试连接；每个写操作一个事务：版本号 → 校验与写入 → 是否还有启用的模型 → 审计 |
| `llm-source.ts` | `PlatformLlmSource`：007 体检每次开始时 `load()` 一次 |
| `url-guard.ts` | 地址校验与出站请求 |
| `mask.ts` | 密钥脱敏（首尾各 4 位；少于 12 位为「已设置」） |

**来源切换**：`PlatformConfig('llm')` 这一行存在，就只用后台配置（全部停用或删除时体检改用模板报告）；不存在时用环境变量 `LLM_PROVIDERS`。第一次在后台保存任何模型即切换，之后不会再退回环境变量。

**密钥**：用 `PLATFORM_SECRET_KEY`（与 `PUSH_SECRET_KEY`、`PHONE_ENC_KEY` 分开）AES-256-GCM 加密，存 base64 密文和脱敏值；接口、日志、告警、审计都不含明文或密文（`tests/integration/admin-config/secret-leak.test.ts`）。审计中密钥只记「已设置 / 已更换」。无法解密时跳过该模型并告警 `LLM_KEY_UNREADABLE`。修改或测试时改了接口地址，必须重新填写密钥（400 `KEY_REQUIRED`），否则运营方可以把已保存的密钥发到自己的地址。更换主密钥会让已保存的密钥全部无法解密，需要在后台重新填写。

**地址**：保存时 `parseProviderUrl` 只许公网 https 域名（不许 IP、localhost、内部域名后缀、端口、用户名密码、查询串）；每次调用经 `guardedFetch`——Node 内置 `https` + 自定义 `lookup`，解析出的任一 IP 属于内网或保留地址就拒绝（防 DNS 重绑定），并告警 `LLM_URL_BLOCKED`；不跟随重定向。环境变量 `LLM_PROVIDERS` 的地址在启动时用同一个 `parseProviderUrl` 校验，调用也走这条路径。**不要设置 `NODE_USE_ENV_PROXY`**：经代理出站时连接的是代理而不是模型域名，`lookup` 校验会失效。

**测试连接**：固定内容（不含卖家数据）、25 秒超时、错误分类为中文提示；每位运营方每分钟 10 次（`rate:llm-test:{operatorId}:{分钟}`）；每次写 `platform.llm.test` 审计（主机名与结果）。

## 套餐配置

| 文件 | 作用 |
|---|---|
| `plans.service.ts` | 列表（含租户数）、保存、dryRun |
| `plan-limits.ts` | 各项额度的范围与「不限」规则 |

- `Plan` 表是额度的唯一来源：`tenancy/plans.ts` 的 `getCurrentPlan` 读表；`ensurePlans` 只补缺失的套餐，重启不会覆盖修改；代码里的 `DEFAULT_PLANS` 只是初始化默认值。
- 保存分两步：短事务写版本号、`Plan` 与审计；只有店铺上限变化时，再逐个租户用小事务执行 001 的 `enforceStoreLimit`（调低暂停超出的店铺并通知所有者，调高恢复）并写 `plan.changed`，单个租户失败只告警 `PLAN_ENFORCE_FAILED`。只改名称或其他额度时不动店铺，避免把所有者自己暂停的店铺重新打开。

## 并发

每块配置一个版本号（`PlatformConfig`，key 为 `llm` / `plans`）。所有写操作带 `expectedVersion`，用条件更新比较并加一，不一致返回 409 `CONFIG_CONFLICT`。

## 测试注意

集成测试共用数据库，模型配置和套餐额度都是全局的：
- 模型配置测试在每个用例前清空（`tests/fixtures/admin-config/helpers.ts` 的 `resetLlmConfig`）
- 套餐测试开始前保存原值、结束后恢复；调低店铺上限的用例用测试中没有其他人用的 `PAID_3`
- 集成测试文件串行执行（`fileParallelism: false`），不要改成并行
