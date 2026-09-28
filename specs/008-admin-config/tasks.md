---
description: "Task list for 008-admin-config"
---

# Tasks: 运营后台：模型与套餐配置

**Input**: Design documents from `/specs/008-admin-config/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/admin-api.md

**Tests**: 需要写测试。SC-003 要求密钥零泄露（扫描测试）；SC-004 要求逐接口负向测试；SC-002、SC-005 要求配置即时生效且重启不回退。每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：本功能不依赖 M0 实测结论，可以立即执行。上游 001、007 已完成。

**Organization**: Phase 2 是两个故事共用的基础（表、版本号、地址校验、`LlmSource` 改造、`getCurrentPlan` 读表）；US1（模型配置）与 US2（套餐配置）互不依赖，可以分别交付。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: 所属用户故事（US1、US2）
- 路径都相对仓库根目录

---

## Phase 1: Setup

- [X] T001 在 `server/.env.example` 增加 `PLATFORM_SECRET_KEY`（base64 编码的 32 字节）；在 `server/src/shared/config/diagnosis-push.ts` 中校验：生产环境必填且长度正确，非生产环境缺省时用固定开发密钥（与 `PUSH_SECRET_KEY` 的开发密钥不同）；返回值增加 `platformSecretKey`；在 `server/tests/unit/diagnosis/llm.test.ts`（现有配置校验测试所在文件）中补测试：生产环境缺失或长度不对时抛错、非生产环境使用开发密钥且与 `PUSH_SECRET_KEY` 的开发密钥不同
- [X] T002 在 `server/prisma/schema.prisma` 新增 `LlmProvider`（id、name @unique、baseUrl、model、apiKeyEnc、apiKeyMasked、position、enabled、updatedBy、createdAt、updatedAt）与 `PlatformConfig`（key @id、version、updatedBy、updatedAt），字段见 data-model 第 1、2 节；执行 `prisma migrate dev --name admin_config`；在 `server/src/shared/tenant/prisma-guard.ts` 的 `GLOBAL_MODELS` 中加入两者

---

## Phase 2: Foundational（两个故事共用）

- [X] T003 [P] 编写 `server/tests/unit/admin-config/url-guard.test.ts`（research R4）：
  - `parseProviderUrl` 接受 `https://api.deepseek.com/v1`、`https://dashscope.aliyuncs.com/compatible-mode/v1`；拒绝 http、IPv4 / IPv6 字面量、`localhost`、单标签主机名、`.local` / `.internal`、非默认端口（含 `:443` 以外的显式端口）、用户名密码、`#`，以及超过 300 字的地址
  - `isBlockedIp`：10/8、172.16/12、192.168/16、127/8、169.254/16、100.64/10、0/8、224/4、240/4、::1、fc00::/7、fe80::/10、`::ffff:10.0.0.1` 均为 true；8.8.8.8、2001:4860::8888 为 false
  - `guardedLookup`（注入假的 DNS 解析）：解析结果中只要有一个内网地址就报错 `URL_BLOCKED`
- [X] T004 [P] 实现 `server/src/admin-config/url-guard.ts`：`parseProviderUrl`、`isBlockedIp`、`guardedLookup`、`guardedFetch(url, init)`（Node 内置 `https.request` + 自定义 `lookup`，只支持本功能用到的 POST JSON，返回标准 `Response`；超时由调用方的 AbortSignal 控制），让 T003 通过
- [X] T005 [P] 实现 `server/src/admin-config/config-version.ts`：`bumpVersion(tx, key, expected, operatorId)`——在事务内读取 `PlatformConfig`（不存在视为 0），与 `expected` 不一致抛 409 `CONFIG_CONFLICT`「配置已被他人修改，请刷新后重试」，一致则 upsert 为 `expected + 1`；并编写 `server/tests/unit/admin-config/mask.test.ts` 覆盖 `maskSecret`（首尾各 4 位；少于 12 位为「已设置」），`maskSecret` 放在同一目录的 `mask.ts`
- [X] T006 把 007 的模型来源改为可加载（research R2）：
  - `server/src/diagnosis/llm/provider.ts` 增加 `LlmSource { load(): Promise<LlmProvider[]> }` 与 `staticLlm(list)`
  - `server/src/diagnosis/deps.ts` 的 `llm` 改为 `LlmSource`；`server/src/diagnosis/jobs/diagnosis-run.ts` 在开始时 `load()` 一次，本次体检沿用
  - 把 `server/tests/fixtures/diagnosis/seed.ts` 等所有传入 `llm: [...]` 的地方改为 `staticLlm([...])`；007 全部测试保持通过
- [X] T007 `server/src/diagnosis/llm/openai-compatible.ts` 的默认 `fetchImpl` 改为 `guardedFetch`（环境变量配置的模型也走同一校验）；`LlmErrorCode` 增加 `URL_BLOCKED`，被拦截时告警 `LLM_URL_BLOCKED`（不含地址参数）；在 `server/tests/unit/diagnosis/llm.test.ts` 中补充 URL_BLOCKED 的分类
- [X] T008 `server/src/tenancy/plans.ts`（research R6）：`PLANS` 改名 `DEFAULT_PLANS`；`ensurePlans` 改为 `createMany({ skipDuplicates: true })` 只补缺；`getCurrentPlan` 从 `Plan` 表读取名称和额度（zod 校验 limits；行缺失或结构不对时用默认值并写错误日志 `plan.row-missing`——`getCurrentPlan` 没有 Redis，不走告警）；更新所有引用 `PLANS` 的地方

**Checkpoint**: 全部现有测试通过（001、006、007 的配额、可查看范围、体检行为不变）

---

## Phase 3: User Story 1 - 在运营后台管理大模型厂商 (Priority: P1) 🎯 MVP

**Goal**: 运营方在后台增删改、排序、启停模型并测试连接；保存后下一次体检即用新配置；密钥零泄露。

**Independent Test**: 新增一个模型并置顶 → 发起体检 → 报告的 provider 是它；停用后 → 改用下一个；全部停用 → 需确认，体检用模板报告。

### Tests for User Story 1 ⚠️

- [X] T009 [P] [US1] 编写 `server/tests/integration/admin-config/llm-providers.test.ts`：
  - 新增、修改（不带 apiKey 保留原密钥；带则替换）、删除、排序；名称重复 409 `NAME_TAKEN`；`expectedVersion` 过期 409 `CONFIG_CONFLICT`
  - 操作后没有启用的模型且未带 `confirmNoProvider` → 409 `NEEDS_CONFIRM`，带上则成功
  - 数据库中只有密文与脱敏值，列表接口返回的对象没有 `apiKeyEnc` 字段
  - 每个写操作写一条 `platform.llm.update` 审计，`tenantId` 为空、`reason` 为请求中的原因；换密钥时 after 为 `apiKey: "已更换"`
- [X] T010 [P] [US1] 编写 `server/tests/integration/admin-config/llm-source.test.ts`：
  - `PlatformConfig('llm')` 不存在 → 返回环境变量配置的 Provider；存在 → 只返回启用项、按 position 排序；存在但全部停用或删除 → 空列表（不退回环境变量）
  - 某个模型的密文被篡改 → 跳过它、告警 `LLM_KEY_UNREADABLE`，其他模型正常
  - 用 `PlatformLlmSource`（注入 FakeLlm 工厂）跑一次 `runDiagnosis`：保存配置前后各发起一次，分别用旧、新模型；体检进行中修改配置不影响本次
- [X] T011 [P] [US1] 编写 `server/tests/integration/admin-config/test-connection.test.ts`：已保存模型用库中密钥；草稿带 id 且无 apiKey 时用原密钥；各类 LlmError 映射为 contracts 中的中文提示；返回耗时；每位运营方每分钟第 11 次返回 429 `RATE_LIMITED`；发送内容是固定测试文本（断言 Fake 收到的 system / user）
- [X] T012 [P] [US1] 编写 `server/tests/integration/admin-config/secret-leak.test.ts`（SC-003）：用一个显眼的测试密钥完成新增、修改、测试连接（成功与各类失败）、删除，并触发一次解密失败；收集期间的日志输出、告警、全部接口响应和审计记录，断言都不包含密钥明文，也不包含密文

### Implementation for User Story 1

- [X] T013 [US1] 实现 `server/src/admin-config/llm-providers.service.ts`：`list`（返回 source、version、脱敏后的模型、环境变量中的模型摘要）、`create`、`update`、`remove`、`reorder`（ids 必须恰好是全部模型），全部在事务内调用 `bumpVersion`、校验地址（`parseProviderUrl`）、加密密钥（`SecretBox` + `platformSecretKey`）、检查「没有启用的模型」确认（research R8）、写审计（research R9）；让 T009 通过
- [X] T014 [US1] 实现 `server/src/admin-config/llm-source.ts` 的 `PlatformLlmSource`（research R1），并在 `server/src/diagnosis/factory.ts` 中组装（web 与 worker 都用它）；让 T010 通过
- [X] T015 [US1] 在 `llm-providers.service.ts` 中实现 `testConnection`（research R5）：固定测试内容、25 秒超时、错误分类到中文提示、Redis 限流 10 次/分钟/运营方；让 T011 通过
- [X] T016 [US1] 实现接口 `web/app/api/admin/llm-providers/route.ts`（GET、POST）、`[id]/route.ts`（PUT、DELETE）、`order/route.ts`（PUT）、`test/route.ts`（POST），全部 `withOperator`，按 contracts/admin-api.md 第 1 节
- [X] T017 [US1] 实现 `web/app/(admin)/admin/LlmProvidersTab.tsx` 并在 `page.tsx` 增加「模型配置」标签：来源提示（部署配置 / 后台配置）、列表（名称、地址、模型名、脱敏密钥、启用、上下移动）、新增与编辑表单（密钥输入框留空表示不修改）、测试连接结果、每次保存要求填写原因、收到 `NEEDS_CONFIRM` 时弹出确认后重发、收到 `CONFIG_CONFLICT` 时提示刷新
- [X] T018 [US1] 让 T012 泄露扫描通过；检查 `web` 与 `server` 中所有记录错误的位置不会输出请求体

**Checkpoint**: US1 独立可用——运营后台切换模型，下一次体检立即使用

---

## Phase 4: User Story 2 - 在运营后台调整套餐额度 (Priority: P2)

**Goal**: 运营方修改套餐名称与额度，所有配额判定立即按新值执行，重启不回退；调低店铺上限时按 001 降级规则处理。

**Independent Test**: 免费版体检次数 3 → 5，已用 3 次的租户可以再体检；可查看天数 7 → 14，看板范围随之变化；重启后仍是新值。

### Tests for User Story 2 ⚠️

- [X] T019 [P] [US2] 编写 `server/tests/unit/admin-config/plan-limits.test.ts`：data-model 第 3 节每一项的范围与「不限」规则（maxStores 0 拒绝、visibleDays 401 拒绝、小数和负数拒绝、autoDiagnosisPerWeek 与 uploadsPerHourPerStore 不能为「不限」），错误信息指明字段中文名
- [X] T020 [P] [US2] 编写 `server/tests/integration/admin-config/plans.test.ts`（修改前保存原值，`finally` 中恢复，research R11）：
  - 改免费版 `aiDiagnosisPerMonth` 3 → 5：已用 3 次的租户 `peekAiDiagnosis` 立即放行，已用次数不变
  - 改免费版 `visibleDays` 7 → 14：`PlanVisibleRangeProvider` 与体检统计期上限立即按 14 天
  - 改 `uploadsPerHourPerStore`、`rebuildPerMonth` 后对应配额检查按新值
  - `maxStores` 调低：`dryRun` 返回超出的租户数且不保存；正式保存后这些租户超出的店铺 `syncEnabled = false`、所有者收到 `SYNC_PAUSED_BY_PLAN` 通知、写 `plan.changed` 事件；调高后恢复
  - 再次运行 `ensurePlans` 不覆盖修改（SC-005）；`expectedVersion` 过期 409；未知的套餐代码返回 404（FR-018）
  - 审计 `platform.plan.update` 含前后值、原因和 `affectedTenants`

### Implementation for User Story 2

- [X] T021 [US2] 实现 `server/src/admin-config/plans.service.ts`：`listPlans`（含每个套餐的租户数）、`updatePlan`（校验、`bumpVersion('plans')`、写 Plan、审计；对当前生效套餐为该 code 的每个租户执行 `enforceStoreLimit` 并写 `plan.changed`）、`dryRun` 统计超出上限的租户数；让 T019、T020 通过
- [X] T022 [US2] 实现接口 `web/app/api/admin/plans/route.ts`（GET）与 `[code]/route.ts`（PUT），`withOperator`，按 contracts/admin-api.md 第 2 节
- [X] T023 [US2] 实现 `web/app/(admin)/admin/PlansTab.tsx` 并在 `page.tsx` 增加「套餐配置」标签：每个套餐一张卡片（名称、6 项额度、「不限」复选框、租户数）；保存前先 `dryRun`，有超出的租户时提示「有 N 个租户的店铺数将超出新上限，超出的店铺会暂停同步」并要求确认；填写原因；冲突时提示刷新

**Checkpoint**: US2 独立可用——改额度即时生效、重启不回退

---

## Phase 5: Polish & Cross-Cutting

- [X] T024 [P] 编写 `web/tests/api/admin-config.test.ts`（SC-004）：扫描 `app/api/admin/llm-providers/**`、`app/api/admin/plans/**` 的全部路由方法并在用例表登记；每个都验证未登录、卖家会话、设备令牌（Bearer）→ 401，运营方未完成 TOTP → 401；另验证 `write-endpoints-guarded` 的路由守卫覆盖测试仍通过
- [X] T025 [P] 在 `specs/001-tenant-auth/data-model.md` §6 增加审计动作 `platform.llm.update`、`platform.plan.update`（审计覆盖测试从此读取），并在 `server/tests/integration/auth/audit-coverage.test.ts` 为两个动作补用例
- [X] T026 [P] 编写 `server/src/admin-config/README.md`（模块边界、来源切换规则、地址校验、密钥与主密钥、版本号、测试隔离注意事项）
- [X] T027 同步文档：`docs/deploy.md` 增加 `PLATFORM_SECRET_KEY`、说明 `LLM_PROVIDERS` 只在后台未保存配置时使用；001 research（套餐额度以 Plan 表为准）；007 `contracts/llm.md` 第 1 节（Provider 来源与每次体检加载）；`docs/PRD.md`「AI 模型可插拔」补充「运营后台可随时切换」（本地版与线上版，线上版改动先经用户确认）
  - 2026-09-28：deploy.md、001 research R11、001 data-model §6、007 contracts/llm.md、本地 docs/PRD.md 已同步；**线上版 PRD 待用户确认后更新**
- [X] T028 运行 `pnpm -r lint`、`pnpm -r typecheck`、server 全部单元与集成测试、web 测试、`pnpm --filter @pdd-profit/web e2e`；按 quickstart.md「人工验证」第 1–9 条逐项执行（第 2、3 条需要真实模型密钥，没有时记录为待办），结果记录到本文件末尾
- [X] T029 运行 `/code-review high`；因为涉及鉴权、密钥和出站请求，再做安全审查，修复发现的问题

---

## Dependencies & Execution Order

### Phase Dependencies

- Phase 1 → Phase 2 → US1 / US2（可并行）→ Phase 5
- T006 必须先于 T014（`LlmSource` 接口）；T004 先于 T007、T013、T015；T008 先于 T021

### User Story Dependencies

- **US1**：依赖 Phase 2（T004–T007）；不依赖 US2
- **US2**：依赖 Phase 2（T005、T008）；不依赖 US1

### Within Each Story

- 测试先写并确认失败 → service → 接口 → 页面
- 同一文件的任务依次执行：T013、T015 都改 `llm-providers.service.ts`；T017、T023 都改 `page.tsx`

## Parallel Examples

```text
Phase 2：T003 + T004（url-guard）与 T005（版本号、脱敏）并行；T008 与 T006 并行
US1 测试：T009、T010、T011、T012 并行
US2 测试：T019、T020 并行
Polish：T024、T025、T026 并行
```

## Implementation Strategy

1. Phase 1–2，跑一次全部现有测试，确认 001、006、007 行为不变
2. US1（MVP）：模型配置可用即可交付，解决「换模型要登服务器重启」
3. US2：套餐额度
4. Polish：隔离扫描、文档、审查

## Notes

- 集成测试共用数据库：修改套餐额度或模型配置的测试必须恢复原值，或在文件内串行执行并清理（research R11）
- `guardedFetch` 无法在本地用 HTTPS 连到公网 IP 的 mock；集成测试通过注入 Provider 工厂或 `fetchImpl` 验证业务逻辑，`guardedLookup` 由单元测试单独覆盖

---

## 验证记录（T028，2026-09-28）

自动化：lint、typecheck 通过；server 555 个测试通过（6 个按条件跳过）、web 35 个、e2e 19 个（新增 `web/tests/e2e/admin/admin-config.spec.ts` 2 个）全部通过。

quickstart「人工验证」对照：

| # | 内容 | 结果 |
|---|---|---|
| 1 | 来源切换：未保存时显示部署配置 | ✅ e2e（admin-config.spec）与集成测试 llm-source |
| 2 | 新增真实模型并测试连接 | ⏳ 需要真实 DeepSeek / 通义千问密钥；测试连接的逻辑与错误提示由 test-connection 集成测试覆盖 |
| 3 | 即时生效（SC-001 计时） | ⏳ 同上需要真实密钥；「保存后下一次体检用新模型、体检中修改不影响本次」由 llm-source 集成测试覆盖 |
| 4 | 停用切换与全部停用确认 | ✅ llm-providers、llm-source 集成测试；e2e 删除最后一个模型时的确认 |
| 5 | 地址校验 | ✅ url-guard 单元测试、llm-providers 集成测试 |
| 6 | 套餐额度即时生效 | ✅ plans 集成测试；e2e 修改免费版体检次数 |
| 7 | 调低店铺上限 | ✅ plans 集成测试（dryRun、暂停、通知、plan.changed、调高恢复） |
| 8 | 重启不回退 | ✅ plans 集成测试（再次运行 ensurePlans） |
| 9 | 审计 | ✅ llm-providers、plans、audit-coverage 集成测试；密钥零泄露扫描 secret-leak |
