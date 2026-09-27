# Research: AI 体检与企业微信推送

**Feature**: 007-ai-diagnosis-push | **Date**: 2026-09-27 | **Spec**: [spec.md](./spec.md)

沿用 005 research R1（`server` 包 + `web` 应用）、R7（BullMQ 队列）、R12（TenantScope + Prisma 守卫）；
003 research R12（告警合并）、`shared/events.ts`（outbox 事件分发）；001 research R8（权限矩阵）、R11（配额）、R14（加密）、R15（通知）；
006 的只读查询层 `server/src/dashboard`。下面只记录 007 新增的决定。

---

## R1. 模块划分

- **Decision**: `server/src/diagnosis/`（清单、代号、模型调用、报告校验、体检任务）和 `server/src/push/`（Webhook 配置、消息模板、发送队列、定时任务、事件订阅）两个模块；
  运营告警只是给 005 T075 的 `shared/alert.ts` 增加一个企业微信出口（R12）。
  页面：`web/app/(app)/diagnosis/**`（体检历史与报告）、`web/app/(app)/settings/push/`（推送设置），看板上的体检入口放进 006 的布局。
- **Rationale**: 体检和推送可以分别交付（US1 不依赖推送）；推送同时服务体检、摘要、通知三类来源。

## R2. 清单结论由规则计算，输入来自 006 的只读查询层

- **Decision**:
  - 纯函数 `runChecks(input, thresholds) → Finding[]`，input 由 `gatherInputs(scope, period)` 调用 006 的查询服务得到：
    overview（本期与对比期）、breakeven、product-rank、funnel、alerts，全部在一个 RunSnapshot 下读取（006 research R4）
  - worker 中没有请求会话，由 006 新增的 `systemDashboardScope(tenantId, storeIds?)` 构造 scope：只含 ACTIVE 店铺，visibleFrom 照常按套餐计算（跨功能影响）
  - 每个 Finding：`{checkId, storeId | null, severity, facts: Fact[], params}`；每个 Fact 有稳定的 key（`F1`、`F2`…）、类型（money / roi / pct / count / days）、
    原始 Decimal 字符串和按展示规则格式化后的文字
  - 阈值默认值放在 `diagnosis/thresholds.ts`（contracts/checks.md），全局生效，MVP 不做租户级覆盖；M0/M2 用真实数据校准
- **Rationale**: FR-002 要求结论不由大模型判断；复用 006 的查询层可以保证体检数字与看板一致，不重复写查询。
- **Alternatives**: 直接查 005/003 的表（重复实现口径，容易与看板不一致）。

## R3. 报告中的数字由系统填入（占位符），不让模型写数字

- **Decision**:
  - 发给模型的只有：代号化的 Finding 列表（每个 Fact 以 `{F12}` 形式出现，旁边给出格式化后的值供模型理解）、固定的写作要求、输出 JSON Schema
  - 模型输出 JSON：`{summary, issues: [{checkId, title, explanation, suggestion, factRefs[]}]}`，正文中引用数字时**必须写占位符** `{F12}`
  - 校验（全部通过才采用，FR-003）：
    1. 符合 JSON Schema（zod）
    2. 去掉占位符后，正文中不允许出现任何阿拉伯数字；唯一例外是统计期天数（如「近 7 天」），按白名单放行
    3. 占位符都存在于本次 Fact 列表；代号都存在于本次代号表（R4）
    4. 不含写操作表述：命中「已为你」「已帮你」「已调整」「已暂停」「已修改」「已关闭」「已提高」「已降低」等词表即失败
    5. 所有 severity = 高 的 Finding 至少在一个 issue 中被引用
  - 通过后：系统把占位符替换为格式化值、把代号换回真实名称，保存为报告
  - 不通过：带上失败原因重写一次；仍不通过 → 模板报告（R7）
- **Rationale**: SC-002 要求 100% 可追溯。让模型写数字再事后比对，会遇到四舍五入、单位、「约」等大量模糊情况；
  占位符让「数字全部来自结论」成为结构性保证，校验只需检查「没有裸数字」。
- **Alternatives**: 模型自由写数字 + 正则比对（误判多）；完全模板化（失去「自然语言诊断」的卖点）。

## R4. 名称代号化

- **Decision**: 每次体检生成 `AliasMap`：店铺 → `店铺1…`，商品 → `商品A…Z、AA…`，推广计划 → `计划1…`；
  商品 ID、商家编码、SKU 规格不进入发给模型的内容。AliasMap 只保存在服务端（DiagnosisRun 中），用于还原和审计。
  发给模型的内容在发送前再扫描一遍：不得包含任何真实店铺名、商品名、计划名（逐一比对），命中即中止并告警（防止代码遗漏）。
- **Rationale**: FR-009；发送前扫描是第二道保险。

## R5. 模型接入：OpenAI 兼容接口，默认 DeepSeek、备用通义千问

- **Decision**:
  - 接口 `LlmProvider.complete({system, user, jsonSchema, timeoutMs}) → {text, usage}`；实现 `OpenAiCompatibleProvider`（DeepSeek 与通义千问的兼容模式都提供 OpenAI 格式的 chat completions 和 JSON 输出），用 `fetch` 调用，不引入 SDK
  - 配置：环境变量 `LLM_PROVIDERS`（JSON 数组，按顺序为默认、备用），每项 `{name, baseUrl, model, apiKeyEnv}`；具体模型版本和香港 VPS 可访问的端点在开工时核对
  - 每次调用超时 25 秒；默认模型超时或返回 5xx → 立即换备用模型；不对同一模型重复重试
  - 记录每次调用的 provider、耗时、token 用量（不记录 prompt 正文）
- **Rationale**: FR-008 可插拔；两家都兼容 OpenAI 格式，一个实现即可；1 分钟的 SC-001 预算里最多容纳「默认 + 备用 + 一次重写」。
- **Alternatives**: 官方 SDK（两家各一个，增加依赖）。

## R6. 体检任务、配额与并发

- **Decision**:
  - 队列 `diagnosis`（BullMQ，worker 并发 3）。`POST /api/diagnosis/runs` 在请求线程中只做：权限校验 → 配额**预检** → 写 DiagnosisRun（QUEUED）→ 入队
  - 优先级：MANUAL 入队 priority = 1，WEEKLY_AUTO = 10；周一 9:00 最多约 50 个自动体检排队时，卖家手动发起的体检仍排在最前面（SC-001）
  - 时间预算从 DiagnosisRun.createdAt 起算（含排队），55 秒仍无合格输出即改用模板（contracts/llm.md 第 5 节）
  - 同一租户同时只有一个进行中的体检：DiagnosisRun 上 `(tenantId) WHERE status IN ('QUEUED','GATHERING','WRITING')` 的部分唯一索引；冲突时返回现有 runId（前端显示进度）
  - 配额：请求时调用 001 `QuotaChecker.peekAiDiagnosis(scope)`（不扣减）；报告由模型成功生成后，在同一事务中调用 `consumeAiDiagnosis(scope)` 扣减并把 run 标为 `charged = true`。
    系统失败、模型全部不可用而改用模板时不扣（FR-011）；模型可用但两次校验都失败而改用模板时，照常扣减（模型已产生费用，卖家也得到了报告）
  - 每周自动体检：`checkAutoDiagnosis(scope)` 校验套餐额度 `autoDiagnosisPerWeek`（默认 1），并用 `(tenantId, trigger='WEEKLY_AUTO', isoWeek)` 唯一索引保证同一周只执行一次（FR-011a、US3 场景 5）
  - 进度：前端每 2 秒轮询 `GET /api/diagnosis/runs/:id`，状态 QUEUED → GATHERING → WRITING → DONE / FAILED
- **Rationale**: 「预检 + 成功后扣减」不需要退还流程；一个租户同时只有一个任务，所以预检和扣减之间不会被并发用完。
- **跨功能影响**: 001 的 QuotaChecker 把 `checkAiDiagnosis` 拆为 `peekAiDiagnosis` + `consumeAiDiagnosis`，新增 `checkAutoDiagnosis`；套餐额度 JSON 新增 `autoDiagnosisPerWeek`（所有套餐默认 1）。

## R7. 模板报告

- **Decision**: `renderTemplateReport(findings)`：按严重程度排序，每个 Finding 用该清单项的固定句式（contracts/checks.md 的「模板句式」列）生成一条；总体判断为「本期发现 {高} 个高风险、{中} 个中风险问题」。
  报告标注「本报告由模板生成」。
- **Rationale**: 模型不可用或输出不合格时仍能交付结果（US1 场景 3、4）。

## R8. 快照与保留期限

- **Decision**: DiagnosisRun 保存 `inputsDigest`、`findings`（JSON，含 Fact 的原始值和格式化值）、`aliasMap`、`report`（JSON，已还原名称）、`generator`（LLM / TEMPLATE）、`provider`、`validationLog`。
  历史报告只读这些字段，不重新查询（FR-007）。每天清理 13 个月前的 DiagnosisRun 和 PushMessage。
- **Rationale**: 报告内容不随之后的数据变化；保留期与原始报表一致（spec Assumptions）。

## R9. 体检意图识别

- **Decision**: 不调用模型。`matchDiagnosisIntent(text)`：去掉空白和标点后，匹配关键词「体检」「诊断」「检查一下」「有什么问题」「帮我看看」「哪里亏」任一即为体检意图；
  其他输入固定回复「问数助手将在后续版本提供，目前支持一键体检」（FR-005）。
- **Rationale**: 只有一个意图，关键词足够；不为此消耗模型调用和配额。

## R10. 企业微信 Webhook

- **Decision**:
  - 地址校验：必须为 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>`，key 为 36 位 UUID 格式；不接受其他主机（同时防 SSRF）
  - 加密保存：新建通用的 `server/src/shared/secret-box.ts`（AES-256-GCM，随机 12 字节 IV，密钥来自环境变量 `PUSH_SECRET_KEY`，与 001 手机号加密的密钥分开）；
    001 T006 的 `phone-crypto.ts` 是手机号专用的，这里不复用它；脱敏显示 `…key=1a2b****9f0e`
  - 日志：logger 配置对 `webhookUrl`、`key` 字段做 redaction；发送函数的错误信息中去掉查询串；测试扫描日志输出（SC-006）
  - 消息：`msgtype = markdown`，content 按 UTF-8 不超过 4,096 字节，超出时按段落截断并以「[查看完整报告]({APP_BASE_URL}/diagnosis/{runId})」结尾（链接需要登录）
  - 限流：每个 Webhook 每分钟最多 20 条；Redis 计数 `push:rate:{pushConfigId}:{minute}`，超出时任务延后到下一分钟（不丢弃，FR-016）
  - 重试：发送失败（网络错误、5xx、errcode ≠ 0）按 30 秒、2 分钟、10 分钟重试 3 次；errcode 为「Webhook 无效」一类时不重试，直接标记失败并在设置页显示（FR-017）
- **Rationale**: 企业微信机器人接口在 HTTP 200 时也可能返回 errcode；地址本身就是密钥，必须按密钥对待。

## R11. 推送来源与去重

- **Decision**: 统一写 `PushMessage(tenantId, type, dedupeKey UNIQUE, payload, status, attempts, lastError)` 再入队 `push-send`，同一 dedupeKey 只会有一条（FR-020）：

  | 来源 | 触发 | dedupeKey |
  |---|---|---|
  | 体检报告 | DiagnosisRun 完成 | `report:{runId}` |
  | 每日摘要 | 每天 9:00（Asia/Shanghai）的定时任务，按租户扇出 | `daily:{tenantId}:{yyyy-mm-dd}` |
  | 每周自动体检 | 每周一 9:00 的定时任务，按租户建 DiagnosisRun；完成后按 REPORT 模板推送，**是否推送只由 enabledWeeklyAuto 决定**（手动体检的报告由 enabledReport 决定） | `report:{runId}` |
  | 店铺被转出 | 订阅 001 `store.transferred`（推给原租户） | `transfer:{fromStoreId}:{at}` |
  | 配额即将用完 / 降级暂停同步 | 订阅 001 `notify.requested` | `notify:{outboxEventId}` |
  | 报表超过 24 小时未同步 | 每 10 分钟扫描，复用 006 的 `evaluateAlerts` 判定；`SyncStaleNotice` 记录每段超时，恢复后关闭 | `stale:{storeId}:{kind}:{staleSince}` |

  租户未配置 Webhook 或关闭了对应开关时，不创建 PushMessage（FR-020）。
- **Rationale**: 所有来源共用一条发送管道、一套去重和重试；「每段超时只推一次」由 staleSince 自然实现。
- **定时任务**: BullMQ repeatable job（cron + `tz: 'Asia/Shanghai'`）；扇出任务只查询开启了对应开关的租户。

## R12. 运营告警推送

- **Decision**: 在 005 T075 的 `shared/alert.ts` 中增加出口 `WeComOpsSink`：环境变量 `OPS_WECOM_WEBHOOK` 有值时启用。
  沿用 003 R12 的合并规则（同一告警键 30 分钟只发一次，累加次数），合并窗口结束时如次数有增加，补发一条「累计 {n} 次」。
  告警载荷类型只允许 `{code, reportKind?, fields?, storeCount, count, firstAt, lastAt}`，由类型约束保证不带经营数据（FR-023）。
  发送走同一个 `push-send` 队列的发送函数，但不写 PushMessage（不属于任何租户）。
- **Rationale**: SC-007 要求 5 分钟内送达；复用已有的告警收集点，不新建告警系统。

## R13. 权限

- **Decision**: 新增 action：`push.configure`（OWNER、ADMIN）、`push.read`（全部角色，只返回是否配置、脱敏地址、开关、最近结果）、
  `aiDiagnosis.read`（全部角色，查看体检历史）。`aiDiagnosis.run` 沿用 001。
- **跨功能影响**: 001 contracts/permissions.md 增加三行。

## R14. 数据删除

- **Decision**: 订阅 `tenant.purge`：删除该租户的 DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice；
  订阅 `store.purge`：删除店铺范围包含该店铺的 DiagnosisRun（报告里有该店数据）和该店的 SyncStaleNotice。
  完成后调用 `purgeAck(tenantId, storeId?, 'diagnosis')`。
- **跨功能影响**: 001 PurgeAck 的 module 增加 `diagnosis`，「全部模块确认」从 3 个变为 4 个。

## R15. 体检入口放在 006 的看板布局中

- **Decision**: 在 006 T021 的看板布局中增加一个入口插槽，007 提供 `DiagnoseEntry`（「一键体检」按钮 + 输入框 + 进度提示），
  使用看板当前选中的店铺作为体检范围。
- **跨功能影响**: 006 contracts/pages.md 第 2 节增加「体检入口」；006 access.ts 增加 `systemDashboardScope`（R2）。

## R16. 测试策略

- **Decision**: Vitest + docker compose（沿用 005 R13）。
  - **单元**：每个清单项的判定与阈值边界；AliasMap 生成与还原；报告校验的五条规则（各有通过和失败用例）；意图识别；Webhook 地址校验与脱敏；消息截断（按字节）
  - **模型替身**：`FakeLlmProvider` 按脚本返回合格 / 含裸数字 / 含写操作表述 / 超时，用于集成测试；真实模型只在人工验证时调用
  - **集成**：体检全流程（含配额预检与成功后扣减、失败不扣、同租户只一个任务、每周只一次）；推送管道（去重、限流延后、重试、errcode 处理）用本地 mock 企业微信服务
  - **隔离**：体检报告、推送设置接口的跨租户负向测试（404）；VIEWER 不能修改推送设置
  - **泄露扫描**：捕获测试期间全部日志和接口响应，断言不出现完整 Webhook 地址（SC-006）；断言发给模型的请求体不出现真实名称（R4）
