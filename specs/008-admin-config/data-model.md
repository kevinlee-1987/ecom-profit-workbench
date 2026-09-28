# Data Model: 运营后台：模型与套餐配置

平台级配置，**不属于任何租户**，没有 tenantId；在 Prisma 租户守卫的全局模型清单中登记（research R10）。

## 1. LlmProvider（新增）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | String (uuid) | 主键 |
| name | String，唯一，≤ 30 字 | 显示名称，也用于告警和体检记录中的 provider 字段 |
| baseUrl | String，≤ 300 字 | 公网 https 域名 + 可选路径，保存前经 `parseProviderUrl` 校验（research R4）；调用时拼 `/chat/completions` |
| model | String，≤ 100 字 | 模型名 |
| apiKeyEnc | String | AES-256-GCM 密文（`PLATFORM_SECRET_KEY`，research R3） |
| apiKeyMasked | String | 首尾各 4 位，中间 `****`；少于 12 位时为「已设置」 |
| position | Int | 顺序，0 起；启用项中 position 最小的是默认模型 |
| enabled | Boolean | 停用的模型不参与体检 |
| updatedBy | String | 最后修改的运营方 id |
| createdAt / updatedAt | DateTime | |

约束：`name` 唯一；`position` 在保存时由服务端重排为 0..n-1 连续值。

## 2. PlatformConfig（新增）

| 字段 | 类型 | 说明 |
|---|---|---|
| key | String，主键 | `llm`、`plans` |
| version | Int | 每次写操作 +1，用于并发冲突检测（research R7） |
| updatedBy | String | 最后修改的运营方 id |
| updatedAt | DateTime | |

- `key = 'llm'` 的行**存在**即表示模型配置以数据库为准；不存在时用环境变量（research R1）。首次保存任何模型操作时创建。
- `key = 'plans'` 的行在首次修改套餐时创建；读额度不依赖它。

## 3. Plan（修改含义，不改结构）

沿用 001 的 `Plan { code, name, limits Json }`。

- **唯一来源**：`getCurrentPlan` 从这里读取名称和额度；代码中的默认值（`DEFAULT_PLANS`）只在初始化时写入缺失的行，**不再覆盖**已有行（research R6）。
- `limits` 结构（null 表示不限）：

| 键 | 可以为「不限」 | 取值范围 |
|---|---|---|
| maxStores | 是 | ≥ 1 |
| visibleDays | 是 | 1–400 |
| aiDiagnosisPerMonth | 是 | ≥ 0 |
| autoDiagnosisPerWeek | 否 | ≥ 0 |
| rebuildPerMonth | 是 | ≥ 0 |
| uploadsPerHourPerStore | 否 | ≥ 1 |

所有值为整数；`name` 1–20 字。套餐种类固定为 BETA、FREE、PAID_1、PAID_2、PAID_3（spec FR-018）。

## 4. AuditLog（沿用 001，新增动作）

| action | targetType / targetId | before / after |
|---|---|---|
| `platform.llm.update` | `LlmProvider` / 模型 id；排序时 `LlmProvider` / `order` | 名称、地址、模型名、顺序、启用；另有 `op`（create / update / delete / reorder）；换密钥时 after 为 `apiKey: "已更换"` |
| `platform.plan.update` | `Plan` / 套餐 code | 名称与全部额度；after 另记 `affectedTenants`（按新店铺上限会有店铺暂停同步的租户数） |
| `platform.llm.test` | `LlmProvider` / 模型 id，草稿为 `draft` | 只有 after：`host`（接口主机名）、`ok`、失败时的 `error` 中文提示；不记密钥、路径和查询参数 |

`tenantId` 为空；`actorType = 'OPERATOR'`；`reason` 必填。同步修改 001 data-model §6 的动作清单。

## 5. 对其他功能的影响

| 功能 | 影响 |
|---|---|
| 001 | `getCurrentPlan` 改读 Plan 表；`ensurePlans` 只补缺；`PLANS` 改名 `DEFAULT_PLANS`；运营后台增加两个标签页；data-model §6 增加两个审计动作 |
| 006 | 无代码改动：可查看范围经 `getCurrentPlan` 读取，改额度即时生效 |
| 007 | `DiagnosisDeps.llm` 改为 `LlmSource`（research R2）；模型调用经 `guardedFetch`；新增告警码 `LLM_KEY_UNREADABLE`、`LLM_URL_BLOCKED` |
| 部署 | 新增环境变量 `PLATFORM_SECRET_KEY`（生产必填）；`LLM_PROVIDERS` 变为「未在后台保存配置时」的默认来源 |
