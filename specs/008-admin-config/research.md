# Research: 运营后台：模型与套餐配置

## R1. 模型配置的来源与生效时机

- **Decision**: 新增平台级表 `LlmProvider`（每个模型一行）和 `PlatformConfig`（每块配置一行，key = `llm` / `plans`，含 version）。
  `PlatformConfig('llm')` 存在即表示「运营方已在后台保存过模型配置」，此后只用数据库中的配置；不存在时用部署时的环境变量（`LLM_PROVIDERS` + 各密钥变量，007 现有逻辑）。
  体检在**每次开始时**读取一次当前生效的配置，本次体检内沿用这份快照（spec FR-009）。
- **Rationale**: 用「配置行是否存在」而不是「模型行数是否为 0」来判断来源——运营方删光全部模型时应改用模板报告（FR-011），而不是悄悄退回环境变量。每次体检读一次数据库（几行）成本可以忽略，不需要缓存和失效通知，web 与 worker 天然一致。
- **Alternatives**: 进程内缓存 + Redis 发布失效消息（多一套机制，MVP 规模不需要）；单个 JSON 配置文档（顺序、启停、密钥轮换都要整体重写，冲突粒度太粗且难审计）。

## R2. 007 体检如何取模型

- **Decision**: `DiagnosisDeps.llm` 从 `LlmProvider[]` 改为 `LlmSource`：`{ load(): Promise<LlmProvider[]> }`。
  - 生产：`PlatformLlmSource`（先读 `PlatformConfig('llm')`：有则读 `LlmProvider` 中启用的行、按 position 排序、解密密钥；无则用环境变量）
  - 测试：`staticLlm([...])` 包装现有的 FakeLlmProvider 列表，现有测试只改一处构造
  - `runDiagnosis` 开始时 `load()` 一次；某个模型的密钥无法解密时跳过它并告警 `LLM_KEY_UNREADABLE`（FR-012）
- **Rationale**: 改动集中在依赖组装和循环开头，007 的代号化、预算、校验、扣次数逻辑一行不动（FR-013）。

## R3. 密钥加密

- **Decision**: 复用 007 的 `SecretBox`（AES-256-GCM，随机 12 字节 IV），新增独立主密钥 `PLATFORM_SECRET_KEY`（base64 32 字节）；非生产环境用固定开发密钥，生产环境缺失时 web 与 worker 启动失败（沿用 007 的配置校验方式）。
  数据库保存密文 `apiKeyEnc` 和脱敏值 `apiKeyMasked`（首尾各 4 位，少于 12 位时为「已设置」）；接口只返回脱敏值。
- **Rationale**: 与企业微信 Webhook 同一套做法，已经过安全审查；主密钥分开，泄露一个不影响另一个。
- **Alternatives**: 密钥仍放环境变量（用户选择了入库，见 spec Clarifications）。

## R4. 接口地址校验与 SSRF

- **Decision**: 两层检查。
  1. **保存时**（`parseProviderUrl`）：必须 `https:`；主机名必须是域名（拒绝 IPv4/IPv6 字面量、`localhost`、单标签主机名、`.local`/`.internal` 等）；端口必须为空（默认 443）；不允许用户名密码、`#`；路径可带（如 `/v1`、`/compatible-mode/v1`）。
  2. **每次调用时**（`guardedFetch`）：用 Node 内置 `https.request`，传入自定义 `lookup`，对解析出的**每个** IP 检查是否为内网或保留地址（10/8、172.16/12、192.168/16、127/8、169.254/16、100.64/10、0/8、224/4、240/4，IPv6 的 ::1、fc00::/7、fe80::/10、::ffff: 映射的上述地址等），命中则拒绝连接并告警 `LLM_URL_BLOCKED`。
  连接时校验而不是先解析再请求，避免 DNS 重绑定（解析与连接之间换 IP）。
  部署配置（环境变量）的模型也走 `guardedFetch`，规则一致。
- **Rationale**: 007 的 Webhook 可以用固定前缀杜绝 SSRF，模型厂商地址是开放的，只能靠「只许公网 https 域名 + 连接时校验 IP」。用内置 `https` 实现，不引入 undici 等新依赖（宪章原则 VI）。
- **Alternatives**: 厂商白名单（DeepSeek、通义千问）——换厂商时要改代码，违背「改完即时生效」；`undici` 的 `Agent({ connect: { lookup } })`——需要新依赖。

## R5. 测试连接

- **Decision**: `POST /api/admin/llm-providers/test`：可以测试已保存的模型（按 id，用库里的密钥），也可以测试编辑中的草稿（地址、模型名、可选的新密钥；未填密钥且编辑已有模型时用原密钥）。
  发送固定内容 `system: "你是连接测试。"`、`user: "请只回复 JSON：{\"ok\":true}"`，超时 25 秒（007 的单次超时），返回 `{ok, ms, error?}`；`error` 为 LlmError 的分类（CONFIG、TIMEOUT、NETWORK、RATE_LIMIT、SERVER、BAD_RESPONSE、URL_BLOCKED）对应的中文提示，不含地址参数和密钥。
  限流：每位运营方每分钟 10 次（Redis 计数，沿用 `shared` 的限流写法）。
- **Rationale**: 007 的 Provider 要求 JSON 输出，测试内容也按 JSON 要求发送，能同时验证模型名和 JSON 模式可用。

## R6. 套餐额度的唯一来源

- **Decision**:
  - `getCurrentPlan` 改为从 `Plan` 表读取名称和额度（zod 校验 limits 结构）；行缺失或结构不对时退回代码默认值并写错误日志 `plan.row-missing`（只可能发生在未初始化或被手工改坏的环境；读额度的路径上没有 Redis，不走告警）。
  - `ensurePlans` 改为「只补缺失的套餐」（`createMany` + `skipDuplicates`），不再覆盖；代码中的 `PLANS` 常量改名为 `DEFAULT_PLANS`，只作初始化默认值。
  - 保存额度：`PUT /api/admin/plans/{code}`，校验范围（spec FR-015），写 Plan、审计、`PlatformConfig('plans').version + 1`；然后对**当前生效套餐为该 code 的每个租户**执行 001 的 `enforceStoreLimit`（调低上限时暂停超出的店铺并通知所有者；调高时恢复因套餐暂停的店铺，与 001 升级规则一致），并为每个租户写 `plan.changed` 事件（006 据此刷新可查看范围）。
  - `dryRun: true` 只返回「将超出新上限的租户数」，页面用它在保存前提示（FR-017）。
- **Rationale**: 所有读额度的地方（配额检查、可查看范围、体检统计期上限）都经过 `getCurrentPlan`，只改这一处即可全部生效。
- **Alternatives**: 进程内缓存额度（修改后需要跨进程失效；每次一条主键查询足够快，006 的性能测试 p95 仍远低于 3 秒）。

## R7. 并发冲突

- **Decision**: 每块配置一个版本号（`PlatformConfig.version`）。所有写操作（新增、修改、删除、排序、改额度）都带 `expectedVersion`，在事务内比较并加一；不一致返回 409 `CONFIG_CONFLICT`「配置已被他人修改，请刷新后重试」（FR-020）。
- **Rationale**: 排序、删除会影响整张列表，按块加版本号最简单；两人同时改不同套餐会被判冲突，但运营方很少，刷新重试的代价可以接受。

## R8. 「没有启用的模型」确认

- **Decision**: 写操作的结果若使启用的模型数变为 0，且请求没有带 `confirmNoProvider: true`，返回 409 `NEEDS_CONFIRM`（附提示文案），页面弹出确认后重发。
  生产和非生产环境行为一致（spec 说生产环境，统一处理更简单、可测）。
- **Rationale**: 放在服务端判断，不依赖页面自觉；测试可以直接覆盖。

## R9. 审计

- **Decision**: 新增两个审计动作，`tenantId` 为空（平台级）：
  - `platform.llm.update`：targetType `LlmProvider`（targetId 为模型 id，排序时为 `order`），before / after 为非敏感字段（名称、地址、模型名、顺序、启用）；更换密钥时 after 中写 `apiKey: "已更换"`，不写脱敏值以外的任何密钥信息
  - `platform.plan.update`：targetType `Plan`，targetId 为套餐 code，before / after 为名称与全部额度，另记受影响的租户数
  同步更新 001 data-model §6 的审计动作清单（审计覆盖测试从这里读取清单）。
- **Rationale**: 沿用 001 的 `writeAudit`（已有写入前的手机号明文检查）；运营后台现有的「审计日志」页可直接按动作筛选查看。

## R10. 租户守卫

- **Decision**: `LlmProvider`、`PlatformConfig` 加入 Prisma 租户守卫的全局模型清单（与 `Plan`、`OperatorAccount` 同类），不带 tenantId。
- **Rationale**: 它们是平台配置而非业务数据（宪章原则 II 针对业务表）；只有运营方接口能读写。

## R11. 测试隔离

- **Decision**: 集成测试共用一个数据库，修改套餐额度或模型配置会影响并行的其他测试。008 的测试在修改前保存原值、结束后在 `finally` 中恢复；模型配置测试通过注入 `PlatformLlmSource` 的依赖使用独立的测试 key 前缀，或在同一文件内串行执行并清理。
  另加一条回归测试：`ensurePlans` 再次运行不会覆盖已修改的额度（SC-005）。
