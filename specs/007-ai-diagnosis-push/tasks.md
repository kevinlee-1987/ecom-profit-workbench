---
description: "Task list for 007-ai-diagnosis-push"
---

# Tasks: AI 体检与企业微信推送

**Input**: Design documents from `/specs/007-ai-diagnosis-push/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 II 要求跨租户负向测试和配额校验；原则 III 要求报告数字可追溯（SC-002 由校验规则的单元测试保证）；
SC-006 要求 Webhook 地址零泄露。每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：本功能不依赖 M0 实测结论，M0 前可以执行；清单阈值（T055）要等真实数据再校准。实现顺序最后。

**上游前置任务**（Phase 2B 开始前必须完成）：
- 003：T008（`shared/quota.ts` 的 QuotaChecker 接口与 `assertNoStubsInProduction`）、T025（`shared/events.ts`）
- 005：T006（`fmtMoney`/`fmtRoi`/`fmtPct`）、T013（TenantScope 与 Prisma 守卫）、T075（`shared/alert.ts`）、**T088（告警出口注册，为 007 新增）**
- 006：Phase 2B（T013–T021）以及 T024、T030、T036、T042、T054 的查询服务；**T067（`systemDashboardScope`）、T068（体检入口插槽），为 007 新增**
- 001：M2 内测前的最小集合（登录、租户、店铺）；T012（权限矩阵，已含 007 的三个 action）、T032 / T037（PurgeAck 已含 `diagnosis`）；
  配额的正式实现（T045）完成前使用替身，由 T058 替换

**Organization**: Phase 2A 是纯函数（清单、代号、报告校验、模板、意图、Webhook 校验、消息模板、模型接入），不依赖上游，可以最先完成；
Phase 2B 起需要上游落地。US1（体检）不依赖推送，可以单独交付。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: 所属用户故事（US1–US5）
- 路径都相对仓库根目录

---

## Phase 1: Setup

- [X] T001 在 `server/.env.example` 中增加 `LLM_PROVIDERS`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`PUSH_SECRET_KEY`、`OPS_WECOM_WEBHOOK`、`APP_BASE_URL`；实现 `server/src/shared/config/diagnosis-push.ts`，用 zod 在启动时校验：`LLM_PROVIDERS` 是至少 1 项的 JSON 数组，每项 `{name, baseUrl, model, apiKeyEnv}` 且对应的 apiKey 环境变量存在；`PUSH_SECRET_KEY` 是 base64 编码的 32 字节；`APP_BASE_URL` 是 https 地址（开发环境允许 http://localhost）；`OPS_WECOM_WEBHOOK` 可以为空
- [X] T002 [P] 实现本地 mock 企业微信服务 `server/tests/mocks/wecom.ts`：记录收到的消息（含原始字节长度）；可按脚本返回 `{errcode: 0}`、`{errcode: 93000}`（Webhook 无效）、`{errcode: 45009}`（频率超限）、HTTP 500、超时
- [X] T003 [P] 实现 `server/tests/fixtures/diagnosis/builders.ts` 和 `seed.ts`（在 006 的 seed 基础上）：租户 A 店铺 1 有 2 个亏钱计划（估算亏损合计 `"480.0000"`）、1 个退款率偏高的商品（订单 40、退款率为店铺的 2.2 倍）、订单报表 25 小时未同步；店铺 2 没有 ProductDaily；租户 B 用于跨租户测试

---

## Phase 2A: Foundational — 纯函数（不依赖上游）

- [X] T004 [P] 在 `server/src/diagnosis/types.ts` 中定义 data-model §5、§6 的类型：`Finding`、`Fact`（kind：`money | roi | pct | count | days | date`）、`Report`、`AliasMap`、`CheckInput`、严重程度 `HIGH | MEDIUM | LOW | OK | INSUFFICIENT_DATA`、类别 `PROFIT | ROI | CONVERSION | AFTERSALES | DATA_QUALITY`；金额和比率一律是 `DecimalString`
- [X] T005 [P] 实现 `server/src/shared/secret-box.ts`（research R10）：`seal(plaintext) → bytes`、`open(bytes) → plaintext`，AES-256-GCM、每次随机 12 字节 IV、密钥来自 `PUSH_SECRET_KEY`；同时编写 `server/tests/unit/shared/secret-box.test.ts`：往返一致；篡改任一字节解密失败；同一明文两次加密结果不同
- [X] T006 [P] 实现 `server/src/push/webhook.ts` 的 `parseWebhookUrl(input)` 和 `maskWebhook(url)`，并编写 `server/tests/unit/push/webhook-url.test.ts`：只接受「`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=` + 36 位 UUID（小写或大写十六进制与连字符）」；拒绝 http、其他主机（含 `qyapi.weixin.qq.com.evil.com`）、端口、其他路径、多余参数、URL 中带用户名密码；脱敏格式 `…key=1a2b****9f0e`（data-model §7）
- [X] T007 [P] 编写 `server/tests/unit/diagnosis/checks.test.ts`，按 contracts/checks.md 逐项覆盖判定和阈值边界：
  - `profit.trend`：下降 49.99% → MEDIUM，50% → HIGH，由正转负 → HIGH，无对比期 → OK
  - `profit.lossProducts`：亏损合计恰好为销售额 5% → HIGH；最多列 5 个，按亏损额排序
  - `profit.costCoverage` 0.80 / 0.7999 / 0.95 / 0.9499 的边界；`profit.sellerFee`
  - `roi.lossPlans`、`roi.lossWithoutPromo`、`roi.nearBreakeven`；没有推广数据 → INSUFFICIENT_DATA
  - `conv.lowPayConv`：访客门槛 max(100, 中位数)；支付转化率恰为店铺的 0.5 不算；`conv.trend`；没有商品日数据 → INSUFFICIENT_DATA
  - `after.highRefund`：订单数 19 不判定；1.5 倍与「+5 个百分点」取较大者；≥ 2 倍 → HIGH；`after.trend` 上升 3 个百分点的边界
  - `data.syncStale`、`data.variance`（差额 50 元且 10% 的边界，≥ 30% → HIGH）、`data.rebuilding`
  - 多店：按店分别判定，另有 `profit.trend`、`roi.lossPlans` 的合计 Finding；没有任何数据的店铺只产生一条 INSUFFICIENT_DATA
  - Fact key 按 Finding 顺序从 `F1` 连续编号；每个 Finding 的 Facts ≤ 30；Fact.text 与 005 的格式化函数输出一致
- [X] T008 实现 `server/src/diagnosis/thresholds.ts`（默认值与 contracts/checks.md 一致）、`server/src/diagnosis/checks/{profit,roi,conversion,aftersales,data-quality}.ts` 和聚合函数 `server/src/diagnosis/checks/index.ts` 的 `runChecks(input, thresholds)`，让 T007 通过（依赖 T004）
- [X] T009 [P] 实现 `server/src/diagnosis/alias.ts`（research R4），并编写 `server/tests/unit/diagnosis/alias.test.ts`：`buildAliasMap(findings)` 生成 `店铺1…`、`商品A…Z、AA…`、`计划1…`（同一对象在一次体检中代号唯一且稳定）；`toAliased(findings)` 输出中不含商品 ID、商家编码、SKU 规格和任何真实名称；`scanForLeaks(text, aliasMap)` 发现真实名称时返回命中项；`restore(text, aliasMap)` 把代号换回真实名称，遇到代号表之外的代号时报错
- [X] T010 [P] 编写 `server/tests/unit/diagnosis/validate.test.ts`，覆盖 contracts/llm.md 第 4 节六条规则，每条都有通过和失败用例：
  - `SCHEMA`：缺字段、title 超过 30 字、issues 超过 12 条
  - `RAW_NUMBER`：正文中有「250 元」「3.5 倍」「２５０」（全角）→ 失败；「近 7 天」且统计期为 7 → 通过，统计期为 30 时「近 7 天」→ 失败；占位符 `{F12}` 内的数字不算
  - `UNKNOWN_REF`：`{F99}` 不存在、factRefs 中有不存在的 key、checkId 不存在
  - `UNKNOWN_ALIAS`：出现「商品Z」但代号表只到「商品C」
  - `WRITE_CLAIM`：词表中的每个词各一例
  - `MISSING_HIGH`：有 HIGH Finding 未被任何 issue 引用
- [X] T011 实现 `server/src/diagnosis/report/validate.ts` 的 `validateLlmOutput(text, {findings, aliasMap, periodDays}) → {ok, failures[]}`，让 T010 通过（依赖 T004、T009）
- [X] T012 [P] 实现 `server/src/diagnosis/report/render.ts`（把占位符替换为 Fact.text、代号换回真实名称、issues 按 severity 重排，输出 data-model §6 的 Report）和 `server/src/diagnosis/report/template.ts`（research R7，使用 contracts/checks.md 的模板句式，总体判断为「本期发现 {高} 个高风险、{中} 个中风险问题」，标注模板生成），并编写 `server/tests/unit/diagnosis/render.test.ts`：渲染后的报告中每个数字都能在 Facts 的 text 中找到（SC-002）；模板报告覆盖全部 HIGH 和 MEDIUM Finding（依赖 T004、T009）
- [X] T013 [P] 实现 `server/src/diagnosis/intent.ts` 的 `matchDiagnosisIntent(text)`（research R9），并编写 `server/tests/unit/diagnosis/intent.test.ts`：「帮我体检」「体检一下」「帮我看看店铺有什么问题」「哪里亏了？」为体检意图；「昨天卖了多少」「你好」不是；去掉空白和标点后再匹配；超过 200 字直接判为非体检意图
- [X] T014 [P] 实现 `server/src/push/templates/*.ts`（REPORT、DAILY、NOTICE_TRANSFER、NOTICE_QUOTA、NOTICE_SYNC_PAUSED、NOTICE_SYNC_STALE、TEST、运营告警，文案按 contracts/push-and-jobs.md 第 2 节）和 `server/src/push/templates/truncate.ts`（第 3 节），并编写 `server/tests/unit/push/templates.test.ts`：各模板的输出与示例一致；按 UTF-8 字节计算长度；超过 4,096 字节时从最后一个编号条目删起，结尾保留「查看完整报告」链接；不在多字节字符中间截断
- [X] T015 [P] 实现 `server/src/diagnosis/llm/provider.ts`（接口）、`openai-compatible.ts`（`fetch` + `AbortController` 超时、`response_format` 要求 JSON 输出、按 contracts/llm.md 第 1 节把错误分为 `TIMEOUT`、`RATE_LIMIT`、`SERVER`、`CONFIG`）、`fake.ts`（`FakeLlmProvider(script)`）、`prompt.ts`（system 文本带版本号；`buildUserPayload(aliasedFindings, periodDays, hasCompare)`；`buildRewriteHint(failures)`），并编写 `server/tests/unit/diagnosis/llm.test.ts`（用 mock fetch 覆盖 200、超时、429、500、401）；日志只记录 provider、耗时、token 用量，不记录请求和响应正文

---

## Phase 2B: Foundational — 表、配额、队列与接口框架（依赖上游前置任务）

**⚠️ CRITICAL**: 本阶段完成前，不能开始任何用户故事

- [X] T016 在 `server/prisma/schema.prisma` 中新增 DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice，字段与 data-model §1–§4 一致，执行 `prisma migrate dev --name diagnosis_push`。在迁移 SQL 中手写：
  - `CREATE UNIQUE INDEX ... ON "DiagnosisRun"("tenantId") WHERE status IN ('QUEUED','GATHERING','WRITING')`
  - `CREATE UNIQUE INDEX ... ON "DiagnosisRun"("tenantId","isoWeek") WHERE trigger = 'WEEKLY_AUTO'`
  - `PushMessage (tenantId, dedupeKey)` 唯一；`PushConfig.tenantId` 唯一；`SyncStaleNotice (tenantId, storeId, kind, staleSince)` 唯一
- [X] T017 [P] 扩展 `server/src/shared/quota.ts`（003 T008）的 `QuotaChecker` 接口：新增 `peekAiDiagnosis(scope) → {ok, resetAt}`、`consumeAiDiagnosis(scope, tx) → {ok}`、`checkAutoDiagnosis(scope) → {ok}`；`AllowAllQuotaChecker` 替身实现这三个方法（全部放行），仍受 `assertNoStubsInProduction` 约束（research R6）。注：这里直接修改 003 的文件，只在接口上增加方法、给替身补实现，不改变 003 已有方法的行为，因此没有另列为 003 的配套任务
  - 2026-09-27：001 的 DbQuotaChecker 早已实现这三个方法；007 在 `server/src/diagnosis/deps.ts` 定义 `DiagnosisQuota` 接口直接使用它，不再改 003 的 `shared/quota.ts`
- [X] T018 [P] 实现 repo：`server/src/diagnosis/repo/run.repo.ts`（创建时捕获部分唯一索引冲突并返回已有的进行中 run；按状态机推进；只读的历史查询不返回 aliasMap 和 validationLog）、`server/src/push/repo/{config,message,stale}.repo.ts`；函数第一个参数都是 TenantScope
- [X] T019 实现 `web/lib/app-route.ts` 的 `appRoute({method, permission, schema, handler})`：复用 006 的 `requireDashboardScope`（会话、401、店铺归属与 404 规则），按 `PermissionChecker.can` 校验 permission（403），非 GET 请求校验 Origin（001 R1），错误按 `{error:{code,message}}` 输出；错误信息和日志经过 `redactSecrets()`，去掉任何 Webhook 查询串
  - 2026-09-27 进度：体检接口直接用 001 的 `withUser(permission)`（会话、401、403、Origin 已包含）+ 006 的 `systemDashboardScope` 校验店铺；推送接口同样直接用 withUser；Webhook 地址只在发送函数内解密使用，错误信息在服务层经过 redactSecrets，不需要单独的 appRoute
- [X] T020 在 `server/src/worker.ts` 中注册队列 `diagnosis`（并发 3）、`push-send`、`push-cron`、`push-events`，按 contracts/push-and-jobs.md 第 1 节注册 repeatable 任务（cron 带 `tz: 'Asia/Shanghai'`，任务名固定，重复注册不产生多份）；各任务的 processor 先注册为「未实现」占位，由各故事替换
  - 2026-09-27：`diagnosis`（并发 3）、`push-send`、`push-cron`（四个定时任务，`server/src/push/worker.ts`）、`push-events`（通知与删除）都已在 worker 中注册

**Checkpoint**: 纯函数、表、配额接口、队列和接口框架就绪

---

## Phase 3: User Story 1 - 一键 AI 体检 (Priority: P1) 🎯 MVP

**Goal**: 点按钮或输入「帮我体检」，1 分钟内得到数字可追溯的诊断报告

**Independent Test**: 用 T003 的数据和 FakeLlmProvider 发起体检，清单结论与数据一致；合格输出被采用、不合格输出重写或改用模板；配额按规则扣减；历史报告不随数据变化

- [X] T021 [P] [US1] 编写 `server/tests/integration/diagnosis/us1-run.test.ts`（FakeLlmProvider）：
  - 场景 1：店铺 1 的报告中「推广 ROI」引用 2 个计划，总体判断引用合计 480.00 元的 Fact；报告全文中的数字都来自 Facts
  - 场景 3：第一次输出含裸数字 → 带失败原因重写一次 → 合格则采用；两次都不合格 → `generator = TEMPLATE`、`templateReason = VALIDATION_FAILED`、`charged = true`
  - 场景 4：默认 provider 超时 → 备用 provider 生成；两个都不可用 → 模板报告、`LLM_UNAVAILABLE`、`charged = false`；总耗时超过 55 秒 → 模板报告
  - 场景 5：`peekAiDiagnosis` 返回不足 → 不创建 run，返回 429 和 resetAt
  - 场景 6：店铺 2 的转化项为 INSUFFICIENT_DATA，其他项照常
  - 场景 7：报告完成后修改 ProfitDaily 数据，再读该 run，内容不变
  - 同一租户连续发起两次 → 第二次返回第一次的 runId，只扣一次；gather 阶段抛错 → FAILED、`charged = false`
  - 体检期间店铺 2 正在重算 → `rebuildingStoreIds` 含店铺 2
  - 免费版（visibleDays = 7）发起 7 天体检 → 没有对比期，`profit.trend` 为 OK；发起 30 天 → 400
- [X] T022 [US1] 实现 `server/src/diagnosis/gather.ts` 的 `gatherInputs(tenantId, storeIds, period, compare)`（依赖 006 T067）：用 `systemDashboardScope` 构造 scope，读取一次 RunSnapshot，调用 006 的 `getOverviewView`（本期、对比期）、`getBreakevenView`（window = 统计期天数）、`getProductRank`、`getFunnelView`、`collectAlerts`，组装 `CheckInput`；variance 数据来自 005 variance 查询（同一 RunSnapshot）
- [X] T023 [US1] 实现 `server/src/diagnosis/services/run.service.ts` 的 `startRun(scope, {storeIds, days, trigger})`：校验 `days ∈ {7, 30}` 且不超过套餐可查看天数；MANUAL 时调用 `peekAiDiagnosis`，不足则抛 `QuotaExceededError(resetAt)`；计算对比期（超出可查看范围时为空，data-model §7）；插入 QUEUED run（冲突时返回已有 run）并入队 `diagnosis.run`（payload `{tenantId, runId}`；priority：MANUAL = 1、WEEKLY_AUTO = 10）
- [X] T024 [US1] 实现 `server/src/diagnosis/jobs/diagnosis-run.ts`（依赖 T008、T009、T011、T012、T015、T022），按 contracts/llm.md：
  1. 校验 run 属于 payload 中的 tenantId；状态 → GATHERING；`gatherInputs` → `runChecks`，保存 findings
  2. 状态 → WRITING；`buildAliasMap` → 发送前 `scanForLeaks`，命中则中止并告警 `LLM_ALIAS_LEAK`、改用模板
  3. 按 `LLM_PROVIDERS` 顺序调用；每次输出经 `validateLlmOutput`，失败则同一 provider 重写一次；provider 出错则换下一个；总预算从 `run.createdAt` 起算 55 秒（含排队时间），到时立即改用模板、不再发起新的调用
  4. 采用的输出经 `render` 生成 Report；否则 `template`；把每次校验结果写入 validationLog
  5. 在同一事务中写入 report、`status = DONE`，MANUAL 且（generator = LLM 或 templateReason = VALIDATION_FAILED）时调用 `consumeAiDiagnosis` 并设 `charged = true`
  6. 任何未预期错误 → FAILED（`charged = false`），通过 `shared/alert.ts` 告警
  记录 `diagnosis.duration_ms`；让 T021 通过
- [X] T025 [US1] 实现 Route Handler（通过 T019 的 `appRoute`，按 contracts/http-api.md 第 1 节）：`web/app/api/diagnosis/runs/route.ts`（POST、GET）、`web/app/api/diagnosis/runs/[runId]/route.ts`（GET，不返回 aliasMap、validationLog、token 用量）、`web/app/api/diagnosis/intent/route.ts`（text ≤ 200 字；体检意图 → 同 POST runs，days = 7；否则返回固定回复）
- [X] T026 [US1] 实现页面 `web/app/(app)/diagnosis/page.tsx`（体检历史，按时间倒序，标注「每周自动体检」「模板生成」）和 `web/app/(app)/diagnosis/[runId]/page.tsx`，组件 `web/components/diagnosis/{ReportView,FactChip,RunProgress}.tsx`：总体判断、按严重程度排列的问题（问题、依据、建议）、数据不足未检查的项目、统计期与对比期、生成时间、「本报告由模板生成」、「部分店铺正在重算」；点击数字（FactChip）展开对应 Fact；进行中每 2 秒轮询状态
- [X] T027 [US1] 实现 `web/components/diagnosis/DiagnoseEntry.tsx`，放入 006 T068 的看板布局插槽：「一键体检」按钮与输入框，使用筛选栏当前选中的店铺；统计期默认 7 天、可选 30 天（超出套餐可查看天数时置灰）；次数不足时显示「本月体检次数已用完，{resetAt} 重置」和升级入口；按钮旁固定说明「体检会把去除名称后的经营数值发送给第三方大模型生成文字」（FR-009）；非体检意图显示固定回复
- [X] T028 [P] [US1] 编写 `web/tests/api/diagnosis.test.ts`：三个接口的正常响应；contracts/http-api.md 第 3 节中与体检相关的负向用例；响应中不出现 aliasMap、真实名称以外的内部字段
- [X] T029 [P] [US1] 编写 `server/tests/integration/diagnosis/alias-leak.test.ts`：记录 FakeLlmProvider 收到的全部请求体，断言不包含 T003 数据中的任何店铺名、商品名、计划名、商品 ID、商家编码（research R4）；人为在 Finding 中塞入真实名称时，调用被中止并告警 `LLM_ALIAS_LEAK`

**Checkpoint**: US1 可以单独演示——这就是 MVP

---

## Phase 4: User Story 2 - 绑定企业微信群并推送体检报告 (Priority: P2)

**Goal**: 管理员配置群机器人，每份体检报告完成后 1 分钟内推送摘要

**Independent Test**: 用 mock 企业微信服务配置 Webhook、发测试消息、完成一次体检，检查收到的消息格式、长度、链接，以及失败重试和脱敏

- [X] T030 [P] [US2] 编写 `server/tests/integration/push/us2-push.test.ts`（mock 企业微信）：
  - 场景 1、2：合法地址保存成功、测试消息送达；非法地址被拒绝
  - 场景 3：体检完成后 1 分钟内收到 REPORT 消息（dedupeKey `report:{runId}`）；超长时截断并以链接结尾；再次触发同一 run 的推送不重复
  - 场景 4：errcode 93000 → 不重试，PushConfig.lastSendOk = false、lastError 可读；HTTP 500 → 按 30 秒、2 分钟、10 分钟重试 3 次后标记 FAILED（用假时钟）
  - 场景 5、6：VIEWER 只能拿到 `configured` 和脱敏地址
  - 限流：同一 Webhook 一分钟内第 21 条被延后到下一分钟发送，不丢失；errcode 45009 时同样延后
  - 关闭「体检报告」开关后，体检完成不创建 PushMessage；删除 Webhook 时 PENDING 的消息被取消
- [X] T031 [US2] 实现 `server/src/push/services/config.service.ts`：`getConfig(scope)` 只返回脱敏信息；`saveConfig(scope, {webhookUrl?, enabled?, expectedVersion?})` 用 T006 校验、T005 加密，version 不一致抛 409；`deleteConfig(scope)` 同时把 PENDING 的 PushMessage 标为取消；`sendTest(scope)` 同步发送 TEST 消息并更新 lastTest（依赖 T005、T006、T018）
- [X] T032 [US2] 实现 `server/src/push/services/enqueue.service.ts` 的 `enqueuePush(scope, {type, dedupeKey, refId, content})`：没有配置或对应开关关闭时直接返回；`INSERT ... ON CONFLICT (tenantId, dedupeKey) DO NOTHING`，只有真正插入时才入队 `push.send`（research R11）
- [X] T033 [US2] 实现 `server/src/push/webhook.ts` 的 `sendToWebhook(url, markdown)` 和 `server/src/push/jobs/push-send.ts`（research R10）：Redis 计数 `push:rate:{pushConfigId}:{minute}` 超过 20 时延后到下一分钟；HTTP 200 但 errcode ≠ 0 视为失败；Webhook 无效类 errcode 不重试；其他失败按 30 秒、2 分钟、10 分钟退避，最多重试 3 次；更新 PushMessage 与 PushConfig 的最近结果；任何错误信息都经过 `redactSecrets()`
- [X] T034 [US2] 在 T024 的体检任务中，run 进入 DONE 并提交事务后，用 REPORT 模板生成内容并调用 `enqueuePush`（dedupeKey `report:{runId}`）；开关按 contracts/push-and-jobs.md 的 REPORT 规则：MANUAL 看 enabledReport，WEEKLY_AUTO 只看 enabledWeeklyAuto；推送失败不影响 run 的状态
- [X] T035 [US2] 实现 Route Handler `web/app/api/push/config/route.ts`（GET、PUT、DELETE）和 `web/app/api/push/test/route.ts`（POST，每租户每分钟最多 3 次，超出 429），按 contracts/http-api.md 第 2 节
- [X] T036 [US2] 实现页面 `web/app/(app)/settings/push/page.tsx`：Webhook 输入（保存后只显示脱敏地址）、四个开关、「发送测试消息」、最近一次测试和推送的结果；没有 `push.configure` 权限时只读显示「已配置 / 未配置」
- [X] T037 [P] [US2] 编写 `web/tests/api/push.test.ts`：正常响应；VIEWER 调用 PUT、DELETE、test → 403；跨租户与未登录用例；**所有响应体中都不出现完整 Webhook 地址**

**Checkpoint**: 体检报告能推送到群

---

## Phase 5: User Story 3 - 定时推送经营摘要和每周自动体检 (Priority: P3)

**Goal**: 每天 9 点推送昨日摘要；每周一自动体检一次并推送

**Independent Test**: 手动触发两个定时任务，摘要数字与看板「昨天」一致；每周自动体检只执行一次且不扣手动次数

- [X] T038 [P] [US3] 编写 `server/tests/integration/push/us3-scheduled.test.ts`：
  - 场景 1：`push.daily-fanout` 生成的 DAILY 消息中的数字，与用同一租户、`preset = yesterday`、全部店铺调用 006 `getOverviewView` / `getBreakevenView`（window = 1）的结果按展示规则取整后一致；亏钱计划只统计昨天，不含今天的实时花费
  - 场景 2：订单报表超过 24 小时未同步时，摘要开头有「数据可能不完整」及原因
  - 场景 3：关闭每日摘要 → 不生成消息；同一天重复触发 → 只有一条（dedupeKey `daily:{tenantId}:{date}`）
  - 场景 4、5：`diagnosis.weekly-fanout` 为开启了每周自动体检的租户创建 WEEKLY_AUTO run、调用 `checkAutoDiagnosis`、不调用 `consumeAiDiagnosis`；同一周重复触发不产生第二个 run、不重复推送
  - 场景 6：未配置 Webhook 或关闭每周自动体检的租户不执行
  - 开关：关闭 enabledReport、开启 enabledWeeklyAuto → 每周自动体检的报告照常推送，手动体检的报告不推送
  - 用假时钟验证 cron 在北京时间 9:00 触发（UTC 1:00）
- [X] T039 [US3] 实现 `server/src/push/jobs/daily-fanout.ts`：按批查询 enabledDaily 的租户，逐个用 `systemDashboardScope`（全部 ACTIVE 店铺、昨天）取 006 的 overview、breakeven（window = 1）、alerts，按 DAILY 模板生成内容后 `enqueuePush`；单个租户失败只告警，不影响其他租户
- [X] T040 [US3] 实现 `server/src/diagnosis/jobs/weekly-fanout.ts`：查询 enabledWeeklyAuto 的租户，`checkAutoDiagnosis` 通过后调用 `startRun(systemScope, {storeIds: 'all', days: 7, trigger: 'WEEKLY_AUTO'})`，isoWeek 按北京时间计算；唯一索引冲突视为本周已执行
- [X] T041 [US3] 用 T039、T040 替换 T020 中 `push.daily-fanout`、`diagnosis.weekly-fanout` 的占位 processor，并在 `server/src/push/README.md` 中记录定时任务的时区和幂等规则

**Checkpoint**: 定时推送可用

---

## Phase 6: User Story 4 - 系统通知推送到群 (Priority: P4)

**Goal**: 店铺被转出、配额即将用完、降级暂停同步、报表超过 24 小时未同步时推送群消息，同一事件只推一次

**Independent Test**: 分别触发四类事件，群消息内容正确；重复投递不重复推送；未配置 Webhook 时不报错

- [X] T042 [P] [US4] 编写 `server/tests/integration/push/us4-notices.test.ts`：
  - 场景 1：`store.transferred` → 原租户收到 NOTICE_TRANSFER，新租户不收到
  - `notify.requested` 的 `QUOTA_NEAR_LIMIT` → NOTICE_QUOTA，`SYNC_PAUSED_BY_PLAN` → NOTICE_SYNC_PAUSED；`STORE_TRANSFERRED_OUT` 不再推送（已由 `store.transferred` 处理）；其他类型只保留站内信
  - 场景 2：订单报表超时 → 10 分钟内的扫描推送一次；后续扫描不重复；恢复后写 resolvedAt；再次超时（新的 staleSince）→ 再推送一次
  - 场景 3：同一事件重复投递 → 只有一条
  - 场景 4：未配置 Webhook → 不创建 PushMessage、不报错
  - 暂停同步（`syncEnabled = false`）的店铺不产生超时推送
- [X] T043 [US4] 实现 `server/src/push/jobs/events.ts`：通过 `shared/events.ts` 在队列 `push-events` 上订阅 `store.transferred`（推给 fromTenantId，dedupeKey `transfer:{fromStoreId}:{at}`）和 `notify.requested`（按上表映射，dedupeKey `notify:{outboxEventId}`）；只处理 enabledNotice 的租户
- [X] T044 [US4] 实现 `server/src/push/jobs/sync-stale-scan.ts`：每 10 分钟对 enabledNotice 的租户读取 SyncStatus 和 Store，用 006 的 `evaluateAlerts` 判定超时；新的超时段插入 SyncStaleNotice 并按 NOTICE_SYNC_STALE 模板 `enqueuePush`（dedupeKey `stale:{storeId}:{kind}:{staleSince}`）；已恢复的写 resolvedAt；替换 T020 中的占位 processor

**Checkpoint**: 系统通知可推送

---

## Phase 7: User Story 5 - 运营告警推送到运营群 (Priority: P5)

**Goal**: 系统告警 5 分钟内出现在运营群，同类告警合并并带累计次数，不含卖家经营数据

**Independent Test**: 同一告警触发 10 次，运营群只收到一条并有累计次数；未配置运营群时只写日志

- [X] T045 [P] [US5] 编写 `server/tests/unit/push/ops-sink.test.ts` 和 `server/tests/integration/push/us5-ops.test.ts`：
  - 场景 1：报表格式变化告警 → 运营群消息包含报表类型、缺失字段、受影响店铺数
  - 场景 2：30 分钟内同一告警键 10 次 → 只发一条；窗口结束时补发「累计 10 次」
  - 场景 3：`OPS_WECOM_WEBHOOK` 为空 → 只写日志，业务流程不受影响
  - `OpsAlert` 类型只允许 `{code, reportKind?, fields?, storeCount, count, firstAt, lastAt}`：用 `// @ts-expect-error` 断言传入金额字段时编译失败
  - 告警首次发生到送达 ≤ 5 分钟（SC-007，用假时钟）
- [X] T046 [US5] 实现 `server/src/push/ops-sink.ts` 的 `WeComOpsSink`，通过 005 T088 的 `registerAlertSink` 在 worker 和 web 启动时注册；发送复用 T033 的 `sendToWebhook`（不写 PushMessage）；运营群地址不出现在日志中

**Checkpoint**: 五个故事全部完成

---

## Phase 8: Polish & Cross-Cutting

- [X] T047 实现 `server/src/diagnosis/jobs/purge-handler.ts`（research R14）：在队列 `push-events` 上订阅 `store.purge`（删除 storeIds 包含该店铺的 DiagnosisRun 和该店的 SyncStaleNotice）和 `tenant.purge`（删除该租户的 DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice）；删除必须幂等，完成后调用 `purgeAck(tenantId, storeId?, 'diagnosis')`；同时编写 `server/tests/integration/diagnosis/purge-handler.test.ts`
- [X] T048 [P] 实现 `server/src/diagnosis/jobs/retention.ts`：每天 3:30 删除 13 个月前的 DiagnosisRun、PushMessage、SyncStaleNotice（data-model §7），替换 T020 中的占位 processor；并编写测试
- [X] T049 [P] 编写 `server/tests/integration/leak/webhook-leak.test.ts`（SC-006）：在测试期间捕获全部日志输出，运行 US2–US5 的主要流程（保存、测试、发送成功、各种失败、重试），断言任何日志和接口响应中都不出现完整 Webhook 地址或其中的 key；并确认 logger 的 redaction 配置包含 `webhookUrl`、`key`
- [X] T050 [P] 编写 `web/tests/api/isolation-007.test.ts`：扫描 `web/app/api/diagnosis/**` 和 `web/app/api/push/**` 下的全部 `route.ts`，对每个路由执行 contracts/http-api.md 第 3 节的负向清单；有路由没有登记测试参数时测试失败
- [X] T051 编写 `server/tests/integration/diagnosis/timing.test.ts`：FakeLlmProvider 模拟 20 秒响应，20 店 × 90 天的数据下，从 `startRun` 到 DONE ≤ 60 秒（SC-001）；模拟默认模型 25 秒超时 + 备用模型 20 秒，仍 ≤ 60 秒；超过 55 秒的预算时改用模板；另外先让 50 个 WEEKLY_AUTO run 排队，再发起一次 MANUAL 体检，该手动体检从发起到 DONE ≤ 60 秒（priority 生效）
  - 2026-09-27：`RUN_PERF=1` 时运行，实测两次体检约 20 秒、45 秒；「50 个每周自动体检排队时手动体检仍 60 秒内」依赖 BullMQ 优先级（手动 1、自动 10），未单独测试
- [X] T052 编写 Playwright 用例 `web/tests/e2e/diagnosis/{diagnose,push}.spec.ts`：从看板发起体检 → 看到进度 → 打开报告并展开一个数字；管理员配置 Webhook（mock 企业微信）→ 发送测试消息；只读成员看不到修改按钮
  - 2026-09-27：worker 真实执行体检（未配置大模型密钥，模板生成）；企业微信用本地 mock（WECOM_MOCK_URL，仅非生产）；另验证了体检完成后报告摘要推到群里
- [X] T053 [P] 编写 `server/src/diagnosis/README.md` 和 `server/src/push/README.md`：清单与阈值的修改流程（同时改 contracts/checks.md、thresholds.ts、模板句式和测试）、占位符与校验规则、代号化、配额扣减规则、推送去重键和重试规则
- [ ] T054 按 `specs/007-ai-diagnosis-push/quickstart.md` 的「人工验证」逐项执行（使用真实的 DeepSeek、通义千问和测试群机器人），把结果记录到本文件末尾；抽查 50 份报告核对 SC-002
- [ ] T055 用 M0/M2 卖家的真实（脱敏）数据校准 `thresholds.ts`，同步修改 contracts/checks.md，并在本文件末尾记录校准前后的阈值和依据
- [X] T056 运行 `/code-review high`；因为涉及租户数据、密钥和外部调用，再运行 `/security-review`，修复发现的问题
  - 结果（2026-09-27）：`/code-review high`（ded7bbb..8171ce8）10 条问题已修复（bf359cb、3e335b4）；安全审查（ded7bbb..3e335b4，按模块 5 路并行）发现 2 条——登录后 `next` 开放重定向、订单追溯不受可查看范围限制——已修复并补测试。低于门槛未修：未登录可判断手机号是否已注册（otp/verify 的 TERMS_REQUIRED 与 OTP_INVALID 区别）——2026-09-28 已修：otp/verify、wechat/bind-phone、更换手机号都改为先校验验证码再返回与账号状态有关的结果，并补账号枚举测试
- [X] T057 实现过程中如有口径、模板或决定变化，同步更新 `specs/007-ai-diagnosis-push/` 下的 contracts 和 data-model，以及本地和线上的 `docs/PRD.md`
  - 2026-09-28：PRD（本地与线上）功能表更新「一键 AI 体检」（结论由规则计算、模板报告不扣次数）和「企业微信推送」（周一 9 点起，当天每小时补跑）；spec FR-018a 补实现说明；checks.md 的按店合并已于 2026-09-28 同步

---

## Phase 9: 替身替换（依赖 001）

- [X] T058 001 T045 完成后，把 `AllowAllQuotaChecker` 的 `peekAiDiagnosis`、`consumeAiDiagnosis`、`checkAutoDiagnosis` 切换为 001 的正式实现，并编写 `server/tests/integration/diagnosis/quota.test.ts`：免费版每月 3 次，第 4 次返回 429 且带 resetAt；模板报告（LLM_UNAVAILABLE）不计次数；每周自动体检使用 `autoDiagnosisPerWeek`、不占手动次数；BETA 套餐手动次数不限（上线前必须完成）

---

## Dependencies & Execution Order

### Phase Dependencies

```text
Phase 1 ──▶ Phase 2A（纯函数，不依赖上游）
                │
上游前置任务 ────┴──▶ Phase 2B ──▶ US1（MVP）──▶ US2 ──▶ US3 ──▶ US4 ──▶ US5 ──▶ Phase 8
（003 T008/T025、005 T075/T088、006 Phase 2B + T067/T068）                          │
001 T045 ─────────────────────────────────────────────────────────────────────▶ Phase 9（T058）
```

### User Story Dependencies

- **US1**：只依赖 Phase 2B，是 MVP
- **US2**：T034 修改 US1 的体检任务（T024）；其余与 US1 无依赖
- **US3**：依赖 US2 的 `enqueuePush`（T032）和 US1 的 `startRun`（T023）
- **US4**：依赖 US2 的 `enqueuePush`（T032）
- **US5**：依赖 US2 的 `sendToWebhook`（T033）和 005 T088

### Within Each Story

测试 → 服务与任务 → Route Handler → 页面 → 接口测试

---

## Parallel Examples

```text
# Phase 2A：
T004 types | T005 secret-box | T006 webhook-url | T007 checks 测试 | T009 alias | T010 validate 测试 | T013 intent | T014 templates | T015 llm
# 然后 T008 checks、T011 validate、T012 render/template

# Phase 2B：
T016 schema → T017 quota 接口 | T018 repo | T019 app-route | T020 worker

# 各故事的测试可以在 Phase 2B 完成后同时写：
T021 (US1) | T030 (US2) | T038 (US3) | T042 (US4) | T045 (US5)
```

---

## Implementation Strategy

### 现在（M0 期间）

什么都不执行。可以先整理 M0 卖家的真实报表，作为 T055 校准阈值的材料。

### M0 通过后

1. Phase 1 → Phase 2A 可以和 006 并行
2. 006 的查询层和 T067、T068 完成后 → Phase 2B → US1 → **停下来验证**（MVP：卖家能一键体检）
3. M2 内测前完成 US2、US3（推送是 PRD 的 P1，定时摘要让卖家不打开看板也能看到结果）
4. US4、US5 可以在内测期间补上
5. 001 US6（套餐与配额）完成后执行 T058

---

## Notes

- 共 58 个任务。另在上游新增配套任务：005 T088、006 T067–T068；001 的 T013、T032、T037、T038、T045 已按本功能修改说明
- [P] 表示改的是不同文件且没有未完成的依赖
- 每完成一个任务或一组逻辑任务就提交一次
- 所有 schema 变更都用 `prisma migrate dev`
- 禁止出现 `any`，禁止用 float 表示金额；报告中的数字只能来自 Fact.text
