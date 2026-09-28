---
description: "Task list for 002-pdd-extension"
---

# Tasks: 拼多多浏览器插件（采集、脱敏、同步）

**Input**: Design documents from `/specs/002-pdd-extension/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。宪章原则 I 要求买家信息在本地剥离且服务端永不接收（SC-003 要求 100% 通过），原则 II 要求不能串店；
每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：M0 判断点通过前**不执行**。平台适配器的采集方式取决于 M0 清单 D5「后台能否静默导出」，标注【M0 确认】的任务（T006、T022、T028、T037、T040、T044）依赖真实后台；本功能整体排在 M0 之后。
标【M0】的任务，要先用真实店铺确认后才能填写适配器细节；在那之前，只能对着 mock-pdd 开发。

**2026-09-28 门控调整**（宪章 2.0.0 原则 VI，用户确认开始插件框架）：M0 前执行与平台无关的部分——同步引擎（存储、任务状态机、请求方式、脱敏引擎、上传、调度、回填、状态）、弹出面板、测试基础设施（mock-pdd 与对接它的**测试适配器** `extension/src/adapters/mock/`（只在 development / e2e 构建中注册，不是拼多多适配器））。
仍然等 M0：T006（STRIP 列名）、T018 中拼多多的 hosts / endpoints / detectStore、T022、T028、T037、T040 的【M0】清单、T043 中依赖真实后台的项。
001 已落地：插件直接对接真实的 `/extension/connect`、设备令牌和绑定接口（T042 随 US1 一并完成，不再写 fake-001）；003 的远程配置、实时推广、错误上报、同步轮次接口也已存在。

**前置依赖**：
- 005 T001（pnpm workspace）
- 003 T018、T019（`packages/pdd-rules` 的列名和个人信息规则）
- 003 T021–T027（上传和状态接口）
- 003 Phase 10 T065–T069（远程配置、实时推广快照、错误上报、同步轮次统计）
- 001（设备令牌、店铺绑定和转移）：尚未编写 spec，本文件先用 fake-001 替身开发

**交给其他功能的需求**：spec US4 中「超过 24 小时没同步，在看板上提示卖家」由 006 看板实现，数据来自 003 的 SyncStatus

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: US1–US6，与 spec.md 对应

---

## Phase 1: Setup

- [X] T001 创建 `extension/` 包，在 `pnpm-workspace.yaml` 中登记。使用 WXT、React、TypeScript（`strict`、`noUncheckedIndexedAccess`），脚本包括 `dev`、`build`、`zip`（Chrome、Edge 和离线包）、`test`、`test:e2e`。版本先用 Context7 核对后锁定（research R1）
  - 2026-09-28：WXT 0.21.4、React 19.3、SheetJS 0.20.3（官方 CDN 包，npm 上的 0.18.5 有已知漏洞）；构建输出 `extension/build/`；开发、e2e 构建带固定公钥，插件 ID 固定（tests/e2e/dev-extension-key.json）
- [X] T002 [P] 编写 `extension/wxt.config.ts` 中的 manifest（research R12）：
  - `permissions` 只有 `["storage", "alarms", "scripting"]`
  - `host_permissions` 来自 `extension/src/adapters/pdd/hosts.ts`【M0 确认具体子域名】，另加 API 域名（环境变量 `VITE_API_ORIGIN`）
  - `externally_connectable.matches` 只包含 web 的域名
  - `minimum_chrome_version: "116"`
  - 不包含 `downloads`、`tabs`、`cookies`、`notifications`、`<all_urls>`
  - 生产构建没有 VITE_API_ORIGIN 时拒绝构建；host_permissions 中拼多多域名等 M0（src/adapters/hosts.ts 为空）；manifest.test.ts 实际构建生产和 e2e 两种模式后断言

  同时编写 `extension/tests/unit/manifest.test.ts`，读取构建出的 manifest，断言权限集合与上面完全一致（FR-020）
- [X] T003 [P] 创建 `extension/vitest.config.ts` 和 `extension/playwright.config.ts`（加载 `build/chrome-mv3` 这个未打包的插件；启动 mock-pdd、fake-001 和 003 测试服务端作为 webServer）
  - playwright.config.ts：模拟后台、服务端 worker、next dev（3100，监听所有地址）；浏览器用 Playwright 自带的 Chromium（品牌版 Chrome 137 起不支持 --load-extension）
- [X] T004 [P] 在 `extension/eslint.config.js` 中配置规则：禁止 `any`；禁止使用 `chrome.downloads`；只允许 `src/core/transport.ts` 调用 `fetch`（适配器必须通过 transport 发请求，这样才能统一核对允许调用的接口清单）；禁止直接使用 `console.*`，只允许 `src/core/log.ts`。同时实现 `extension/src/core/log.ts`：只输出白名单字段 `{event, storeId, kind, subKind, state, code, attempts, rowCount, durationMs}`，其他字段一律丢弃，保证报表内容和买家信息不会出现在控制台日志里；并编写 `extension/tests/unit/log.test.ts`
  - fetch 只允许 core/transport.ts（平台）和 core/api-client.ts（本产品服务端）；禁止 downloads API；日志白名单字段见 core/log.ts

---

## Phase 2: Foundational

**Purpose**: 共享规则包中的脱敏部分、本地存储、适配器接口、任务状态机、请求方式、脱敏与自检、API 客户端、远程配置、错误上报，以及测试用的模拟后台。

- [X] T005 [P] 实现 `packages/pdd-rules/src/province.ts` 的 `extractProvince`，并编写 `packages/pdd-rules/tests/province.test.ts`，覆盖 contracts/pdd-rules.md 的约束 2：34 个省级行政区，带或不带后缀、直辖市、自治区全称和简称都能识别，乱写的地址返回 '未知'，不会抛错
  - 已随 003 T018 完成（packages/pdd-rules/src/province.ts，测试在 tests/pii.test.ts 的 extractProvince 一节）
- [ ] T006 [P] 在 `packages/pdd-rules/src/strip.ts` 中定义各类报表的 STRIP 规则（`dropHeaders`、`addressHeader`、`provinceHeader: '省份'`）【M0 确认列名】，并编写 `packages/pdd-rules/tests/strip.test.ts`，覆盖约束 1：对 fixture 应用 STRIP 规则后，`scanPii` 不会命中列名黑名单。依赖 003 T018、T019
- [X] T007 [P] 实现 `extension/src/storage/`：
  - 对 `chrome.storage.local` 做类型化封装：AuthState、StoreBindingCache、SyncJob 表、SchedulerState、BackfillProgress
  - 对 `chrome.storage.session` 做类型化封装：StoreLock
  - IndexedDB `pdd-profit-temp` 的 TempFile 存取，以及「超过 24 小时删除」的清理函数
  - 同一个 Service Worker 内对同一存储键的读改写串行执行（storage/local.ts serialized）

  字段与 data-model §A 一致
- [X] T008 [P] 实现 `extension/src/core/adapter.ts`：PlatformAdapter 接口、ReportTarget、Transport、`AdapterError`，错误码包括 `LOGIN_EXPIRED, RATE_LIMITED, EXPORT_TIMEOUT, ENTRY_CHANGED, TRANSPORT_REJECTED, NETWORK`，与 contracts/platform-adapter.md 完全一致
  - 相对契约的调整（已同步 contracts/platform-adapter.md）：新增 loginUrl、stripRule()、targets().allowPageFallback；导出三个方法带请求方式参数；step 取任务状态名
- [X] T009 实现 `extension/src/core/jobs.ts`，依赖 T007：
  - SyncJob 状态机，状态原文照写：`QUEUED, EXPORT_REQUESTED, WAITING_EXPORT, DOWNLOADING, STRIPPING, UPLOADING, WAITING_SERVER, DONE, FAILED, PAUSED_FORMAT, ABORTED_STORE_CHANGED, SKIPPED_LOGIN, REJECTED`
  - 每次迁移都先写入 storage 再返回；同一个 jobId 有未完成的任务时不重复创建；已结束的任务保留 7 天后清理
  - 同时编写 `extension/tests/unit/jobs.test.ts`：覆盖每个合法迁移和非法迁移；在任意一步模拟 Service Worker 重启，都能从保存的状态继续
  - 另加 SPLIT（文件过大拆分后的原任务）；FAILED 记下失败前的步骤（resumeFrom），到了重试时间回到那一步；最多重试 8 次
- [X] T010 实现 `extension/src/core/transport.ts`（research R3）：
  - `BackgroundTransport`：`fetch(url, {credentials: 'include'})`
  - `PageTransport`：`chrome.tabs.create({url, active: false})` → 等待页面加载 → `chrome.scripting.executeScript({world: 'MAIN'})` 在页面中发起同一个请求 → 关闭标签页；超时 60 秒
  - 两者都要先核对目标 URL 是否在适配器的允许调用清单中，不在就直接抛错
  - 同时编写 `extension/tests/unit/transport.test.ts`（用模拟的 chrome API）
  - BackgroundTransport 跟随重定向时，最终地址也必须在允许清单中；浏览器实现在 core/transport-browser.ts
- [X] T011 实现 `extension/src/core/strip.ts`（research R5），依赖 T005、T006：
  - 解析：CSV 用 TextDecoder 按 BOM、UTF-8、GBK 依次尝试；XLSX 只读第一个工作表，保留表头前的说明行
  - 去掉 dropHeaders 中的列，用 `extractProvince` 从地址列生成「省份」列
  - 自检：调用 `pdd-rules.scanPii`，命中，或者找不到预期的列，都抛 `StripSelfCheckError`
  - 输出：CSV 为带 BOM 的 UTF-8，XLSX 为单工作表，列顺序和说明行保持不变
  - 同时编写 `extension/tests/unit/strip.test.ts`：合成的订单报表脱敏后，个人信息列不见了、多了「省份」、其余不变；故意漏掉一列时自检能拦下；10 万行在 30 秒内完成
  - 规则由适配器的 stripRule() 提供（拼多多的规则等 M0，未配置时抛 RULES_MISSING → 暂停这一类）；说明行除列名规则外还检查内容；10 万行实测约 1 秒
- [X] T012 实现 `extension/src/core/api-client.ts`（依赖 T007）：从 `VITE_API_ORIGIN` 读取服务端地址，所有请求带 `Authorization: Bearer <deviceToken>`；收到 401 时清空 AuthState；按 contracts/server-api.md 提供各个接口的类型化调用
- [X] T013 [P] 实现 `extension/src/core/remote-config.ts`：每 6 小时调用一次 `GET /api/extension/config`，结果写入 SchedulerState；`isUploadBlocked()`（当前版本低于 minVersion 时返回 true）；`isKindDisabled(kind, subKind)`
- [X] T014 [P] 实现 `extension/src/core/errors-report.ts`：
  - `report({storeId?, kind, step, code, pageMarker})`，自动附上 pluginVersion 和 adapterVersion
  - `reportRound({storeId, roundId, purpose, startedAt, finishedAt, items: [{kind, subKind?, outcome: 'DONE' | 'FAILED' | 'SKIPPED_LOGIN' | 'PAUSED_FORMAT' | 'REJECTED' | 'ABORTED_STORE_CHANGED', code?}]})`：每轮同步结束后调用 `POST /api/extension/sync-rounds`，用于服务端统计 SC-002 的同步成功率

  在客户端先校验 pageMarker 不超过 200 个字符且只含路径类字符，不符合就改为 `invalid`；同时编写单元测试，断言上报的内容中不会出现任何报表字段
- [X] T015 实现 `extension/tests/mock-pdd/server.ts`（模拟的拼多多后台）：
  - 登录 Cookie、店铺信息接口
  - 四类报表的「发起导出 → 查询是否生成 → 下载」，fixture 中包含个人信息列
  - 实时推广接口
  - 可以切换的故障模式：`rateLimit`、`exportTimeout`、`loginExpired`、`switchStore`、`requireAntiParam`（后台请求被拒，只有页面请求能成功，用来测试 PageTransport）、`entryChanged`（导出接口返回结构异常，模拟平台改版）、`largeFile`（生成超过 45 MB 的报表）
  - 001 已落地，不写 fake-001（插件直接对接真实的连接页、设备令牌和绑定接口）；测试适配器在 src/adapters/mock/，只在 development / e2e 构建中注册，生产包中没有它的代码

  同时实现 `extension/tests/e2e/fake-001.ts`：`/extension/connect` 页面、`GET /api/stores`、`POST /api/stores/bind`、`POST /api/stores/transfer`，用于 001 落地之前

**Checkpoint**: 各故事可以开始

---

## Phase 3: User Story 1 - 安装插件并绑定店铺 (Priority: P1) 🎯 MVP

**Goal**: 登录产品账号 → 识别当前登录的拼多多店铺 → 绑定，或在确认后转移

**Independent Test**: quickstart 2.1；US1-1 到 US1-4

- [X] T016 [P] [US1] 编写 `extension/tests/e2e/us1-bind.spec.ts`：
  - US1-1：登录 → 识别店铺 → 绑定
  - US1-2：拼多多未登录时不提供绑定
  - US1-3：PLAN_LIMIT
  - US1-4：店铺已被其他租户绑定 → 确认后转移；TRANSFER_COOLDOWN 时提示联系客服
  - 来自非本产品域名的 DEVICE_TOKEN 消息被忽略
  - 6 个用例全部通过（连真实的 001 服务端）；冷却期内服务端在绑定时就返回 TRANSFER_COOLDOWN，不再出现转移确认
- [X] T017 [US1] 实现 `extension/src/core/auth.ts`（research R9）：打开 web 的 `/extension/connect`；在 `chrome.runtime.onMessageExternal` 中只接受来自 `externally_connectable` 域名的 `DEVICE_TOKEN` 消息；写入 AuthState；提供退出登录。001 实现前，可以通过环境变量 `VITE_DEV_DEVICE_TOKEN` 注入开发令牌，这个变量只在 dev 构建中生效
  - 2026-09-28：发送方除 externally_connectable 限制外，再核对页面必须是本产品的 /extension/connect；001 已落地，不再需要 VITE_DEV_DEVICE_TOKEN
- [ ] T018 [US1] 实现 `extension/src/adapters/pdd/`：
  - `hosts.ts`（host 清单）
  - `endpoints.ts`（真实地址【M0】，测试构建时指向 mock-pdd）
  - `allowlist.ts`：允许调用的接口清单，只包含读取和发起导出这两类
  - `store.ts`：`detectStore()` 和 `checkLogin()`【M0 确认取店铺 ID 的接口或页面】，detectStore 的结果缓存不超过 1 分钟
  - `index.ts`：注册 PlatformAdapter
- [X] T019 [US1] 实现 `extension/src/core/binding.ts`：
  - 用 `GET /api/stores` 刷新 StoreBindingCache
  - `bind()` 调用 `POST /api/stores/bind`，处理 200 / 409 `BOUND_TO_OTHER_TENANT` / 409 `TRANSFER_COOLDOWN` / 403 `PLAN_LIMIT` / 429
  - 转移时调用 `POST /api/stores/transfer`
  - 绑定成功后触发回填（US5，由 T036 接入）
  - 403 FORBIDDEN_ROLE（只读成员）记入调度状态并暂停全部同步（T045）；绑定或转移成功后回调 startBackfill（T036）
- [X] T020 [US1] 实现弹出面板 `extension/src/entrypoints/popup/`：登录入口、识别到的店铺卡片、绑定按钮、转移确认对话框（写明「原账号的历史数据不会转给你」）、各种错误提示
  - 面板只发消息给 Service Worker（core/controller.ts），不直接访问平台或改任务状态；打开期间每 2 秒刷新

**Checkpoint**: 可以装插件、绑店铺

---

## Phase 4: User Story 2 - 手动同步四类报表 (Priority: P2)

**Goal**: 立即同步：导出 → 下载 → 脱敏和自检 → 上传 → 按结果更新状态

**Independent Test**: quickstart 2.2–2.5；US2-1 到 US2-5

- [X] T021 [P] [US2] 编写 `extension/tests/e2e/us2-manual-sync.spec.ts`：
  - 四类报表都得到 SUCCEEDED 批次
  - 读取 003 测试服务端保存的原始文件，表头中没有任何个人信息列，并且有「省份」列（SC-003）
  - rateLimit 下逐步加大间隔重试；exportTimeout 时报 EXPORT_TIMEOUT
  - switchStore 时任务变为 ABORTED_STORE_CHANGED，服务端没有收到文件
  - 服务端返回 REJECTED_PII 时，暂停这一类并上报错误
  - requireAntiParam 时自动改用 PageTransport，最终成功
  - 打开 mock-pdd 的 `entryChanged` 开关后，这一类暂停，003 测试服务端在一轮同步内收到 collect-errors 上报（code = ENTRY_CHANGED，SC-007）
  - 模拟生成一个超过 45 MB 的报表 → 拆成两段重新导出，两段都上传成功
  - 每轮同步结束后，服务端收到一条 sync-rounds 记录
  - 4 个用例通过：四类上传（服务端没有检出个人信息）、切换店铺中止、改用页面请求、改版暂停后重试恢复。限流、导出超时、超过 45 MB 拆分、服务端 REJECTED_PII 由 tests/unit/sync-runner.test.ts 覆盖（e2e 里等待重试间隔太久）
- [ ] T022 [US2] 实现 `extension/src/adapters/pdd/reports/{order,bill,promo,product}.ts`：每类的 `requestExport`、`pollExport`、`download`，并声明 `targets()` 中的 transport 和 maxRangeDays【M0】；把用到的接口登记到 allowlist。同时编写 `extension/tests/unit/adapters/pdd/*.test.ts`：读取 `m0-validation/samples/pdd-responses/`（M0 录制并脱敏，不进 git），没有时打印 SKIPPED 并跳过
- [X] T023 [US2] 实现 `extension/src/core/uploader.ts`：用 multipart 调用 `POST /api/ingest/uploads`，字段包括 kind、subKind、rangeFrom、rangeTo、downloadedAt、platformStoreId、pluginVersion；然后轮询批次状态，直到进入终态；按 contracts/server-api.md 中「插件对上传结果的处理」的表更新任务状态；`isUploadBlocked()` 为 true 时不上传
  - 上传与轮询批次状态实现在 core/sync-runner.ts 的 UPLOADING / WAITING_SERVER 两步（没有单独的 uploader.ts）；UNREADABLE 按格式问题处理（暂停这一类并上报），合约表中没有列出
- [X] T024 [US2] 实现 `extension/src/core/sync-runner.ts`，由它推动 SyncJob 往下走：
  - 在发起导出前、下载完成后、上传前三个时间点核对当前登录的店铺，不一致就进入 ABORTED_STORE_CHANGED 并丢弃内存中的文件（research R8）
  - 拼多多登录过期时进入 SKIPPED_LOGIN
  - 脱敏完成之后，才可以把文件写入 TempFile
  - 重试间隔为 1、2、4…分钟，上限 60 分钟；超过 10 分钟仍未生成记为 EXPORT_TIMEOUT
  - 收到 TRANSPORT_REJECTED 时，如果这一类允许用 PAGE 方式就改用一次
  - 发生 AdapterError 时调用 errors-report；每轮结束时调用 `reportRound`（C1）
  - 脱敏后的文件超过 45 MB 时：把日期范围对半拆成两个子任务重新导出，原任务标记为已拆分；拆到只剩 1 天仍超过 45 MB 时，任务失败并上报 `FILE_TOO_LARGE`（spec 边界情况：单个上传文件不超过 50 MB）
  - 另加：回填或推广同步占着店铺锁时，「立即同步」和日常同步排在它后面（pendingRound），不会被合并掉；FAILED 按失败前的步骤续跑；单元测试 tests/unit/sync-runner.test.ts 14 个场景
- [X] T025 [US2] 在弹出面板中加入「立即同步」按钮和按类别显示的进度（等待中 / 进行中 / ✓ 条数 / 失败原因）
  - 回填进行中也可以点「立即同步」（排队，提示「这一段完成后马上开始同步」）

---

## Phase 5: User Story 3 - 自动同步 (Priority: P3)

**Goal**: 按照随机间隔、推广每小时、实时每 15 分钟的节奏在后台静默同步；错过的闹钟只执行一次；每家店同时只有一轮同步；多个浏览器环境之间不串店

**Independent Test**: quickstart 2.3、2.9；US3-1 到 US3-4

- [X] T026 [P] [US3] 编写 `extension/tests/unit/scheduler.test.ts`：
  - 下一次日常同步时间落在 2–4 小时之间，并使用远程配置的间隔
  - 错过 3 次闹钟只执行 1 次
  - 同一店铺同时只能拿到一把锁
  - 自动同步进行中点手动同步，会合并成一轮
  - 拼多多未登录时不入队
  - 被 disabledKinds 停用的类别不入队
  - 2026-09-28：tests/unit/scheduler.test.ts 7 个用例（含登录恢复后补同步、实时推广）
- [X] T027 [US3] 实现 `extension/src/core/scheduler.ts`（research R7）：
  - 四个闹钟：`sync-regular`（每次执行后按随机间隔重新设置）、`sync-promo`（60 分钟）、`promo-realtime`（15 分钟）、`tick`（有进行中的任务时每 1 分钟）
  - StoreLock
  - 插件启动或电脑唤醒时，如果已经过了应同步的时间，5 分钟内补一次
  - 在 `extension/src/entrypoints/background.ts` 中注册
  - 登录过期期间 tick 每分钟检查一次，恢复后 1 分钟内补一次日常同步；onAlarm 可注入时钟，单元测试不用真实等待
- [ ] T028 [US3] 实现 `extension/src/adapters/pdd/realtime.ts` 的 `fetchRealtimePromo()`【M0】，只读，接口登记到 allowlist
- [X] T029 [US3] 实现 `extension/src/core/realtime.ts`：每 15 分钟调用 `fetchRealtimePromo` → `POST /api/ingest/promo-realtime`；失败只记录并上报，不影响报表同步（FR-011）
  - 读取期间换了店铺则丢弃；失败上报 kind = PROMO_REALTIME
- [X] T030 [US3] 编写 `extension/tests/e2e/us3-auto.spec.ts`：
  - 浏览器的定时闹钟不能快进，所以测试构建通过远程配置压缩间隔：日常同步 2–4 分钟、推广 1 分钟、实时 1 分钟（Chrome 闹钟的最短周期是 30 秒）。
    用约 10 分钟的真实时间验证：日常同步至少 2 次、推广每分钟一次、实时快照有更新；间隔的随机性由 T026 的单元测试覆盖
  - loginExpired 期间不发起任何导出
  - 两个浏览器上下文分别登录不同的模拟店铺，服务端的数据不串店（US3-4、US6 的自动化部分）
  - 服务端远程配置不允许把间隔压到几分钟（最短 15 分钟），改为让闹钟马上触发：日常同步、推广、实时、登录过期不导出、两个浏览器不串店，4 个用例通过；随机间隔和错过闹钟由单元测试覆盖

---

## Phase 6: User Story 4 - 同步状态与登录过期提醒 (Priority: P4)

**Goal**: 每类报表的上次同步时间、条数和结果都能看到；登录过期、连续失败、需要升级时有明确提醒

**Independent Test**: quickstart 2.6、2.7；US4-1 到 US4-4

- [X] T031 [US4] 实现 `extension/src/core/status.ts`：
  - 从 SyncJob 和 SchedulerState 推导出 StatusView
  - 角标规则：有提醒显示「!」，同步中显示「…」，其他情况为空
  - 同一类连续失败 3 次时，给出卖家能读懂的原因和「重试」动作
  - 发现登录恢复后清除提醒，并在 5 分钟内补一次同步
  - 另加 roundRunning（回填不算），用来决定「立即同步」能不能点；角标更新失败不影响同步
- [X] T032 [US4] 在弹出面板中加入状态区：每类报表的上次同步时间、条数、结果；登录过期时提示并提供跳转链接（loginUrl）；提示升级；PAUSED_FORMAT 时显示「报表格式变化，已暂停该类同步」和「重试」按钮
  - 状态区在 App.tsx：每类的上次同步时间、条数、结果；提醒区含登录跳转和「重试」
- [X] T033 [US4] 编写 `extension/tests/e2e/us4-status.spec.ts`：US4-1 到 US4-4；远程配置中 minVersion 高于当前版本时，停止上传并提示升级（FR-022）
  - 3 个用例通过：条数和时间、登录过期「!」与恢复后补同步、最低版本停止上传；连续失败 3 次由 tests/unit/status.test.ts 覆盖

---

## Phase 7: User Story 5 - 首次绑定后回填历史数据 (Priority: P5)

**Goal**: 绑定后自动回填 90 天，从近到远，可以断点续传，不和日常同步同时进行

**Independent Test**: quickstart 2.8；US5-1、US5-2

- [X] T034 [P] [US5] 编写 `extension/tests/unit/backfill.test.ts`：按 maxRangeDays 分段；从近到远；类别按订单 → 资金明细 → 推广 → 商品的顺序；从 doneRanges 断点继续；有日常同步时不执行
  - tests/unit/backfill.test.ts：12 段的先后顺序、段间间隔、断点续传、有日常同步时不回填、日期段合并
- [X] T035 [US5] 实现 `extension/src/core/backfill.ts`（research R13）：生成回填任务；每段之间随机间隔 20–60 秒；进度写入 BackfillProgress；在面板上显示「历史数据回填 x/90 天」
  - 每段一轮、一个任务，和日常同步共用店铺锁；全部完成后停止 tick
- [X] T036 [US5] 在 `extension/src/core/binding.ts` 中接入：绑定或转移成功后启动回填；编写 `extension/tests/e2e/us5-backfill.spec.ts`：中途重启浏览器，从中断处继续，已完成的日期段不重复上传
  - e2e：第一段完成后重启浏览器，继续下一段，已完成的段只导出过一次

---

## Phase 8: User Story 6 - 在指纹浏览器中使用 (Priority: P6)

**Goal**: 在 Chrome、Edge、紫鸟、AdsPower 中都能安装、绑定和同步

**Independent Test**: quickstart 3（人工）

- [ ] T037 [US6] 编写 `extension/docs/install-fingerprint.md`：紫鸟和 AdsPower 的离线安装步骤；确认两者的内核版本 ≥ 116【M0】；在 `pnpm zip` 的产物中附上离线安装包
- [ ] T038 [US6] 编写 `extension/docs/acceptance-checklist.md`：四种浏览器 × 安装、绑定、立即同步、8 小时自动同步、登录过期提醒；另外在 Chrome 中对一家新绑定的店铺，给 90 天回填计时，不超过 2 小时（SC-005，平台未限流时）。在测试店铺中人工执行，并记录耗时和结果（SC-001、SC-004、SC-005、SC-006）
  - 2026-09-28：清单已写（extension/docs/acceptance-checklist.md），执行要等拼多多适配器完成（M0 之后）

---

## Phase 9: Polish & Cross-Cutting

- [X] T039 [P] 编写 `extension/tests/unit/allowlist.test.ts`：静态扫描 `src/adapters/**` 中出现的所有 URL，断言每一个都在 allowlist 和 host_permissions 中，并且都不是写入类接口（FR-008、FR-020）
  - 扫描 src/adapters/** 中每个 `{ method, url }` 请求，逐个用允许清单核对，并检查写入类路径、域名在 host_permissions 中、适配器不直接 fetch
- [X] T040 [P] 编写 `extension/README.md`：列出全部【M0】待确认项（host 子域名、店铺 ID 的来源、各类报表的导出接口和 maxRangeDays、transport 能否后台请求、实时推广接口、STRIP 列名、内核版本）；说明怎样修改适配器；发布流程（改规则时必须升级 RULES_VERSION，并同时提高服务端的 minVersion）
  - 2026-09-28：README 已写，列出 8 项【M0】待确认项和适配器编写、发布流程；各项的取值等 M0 实测后填写
- [X] T041 [P] 在 `extension/store/` 中准备 Edge 和 Chrome 商店的描述与隐私声明：写明只读、只采自己店铺的数据、「不碰你的买家数据」、每项权限的用途
  - extension/store/listing.md：简短描述、详细描述、权限说明、隐私声明；正式产品名 M2 前确定后替换
- [X] T042 001 落地后，把 fake-001 替身和 `VITE_DEV_DEVICE_TOKEN` 替换为真实的令牌和绑定接口，并补充端到端测试（上线前必须完成）
  - 001 已落地：插件直接对接真实的 /extension/connect、设备令牌、GET /api/stores、bind、transfer；e2e 连真实服务端（没有写 fake-001）
- [X] T043 按 `specs/002-pdd-extension/quickstart.md` 的第 1–2 节逐项验证，把结果记录到本文件末尾
  - 2026-09-28：结果记录在本文件末尾「T043 验证记录」
- [ ] T044 运行 `/code-review high` 和 `/security-review`（本功能涉及个人信息、令牌和多店隔离），修复发现的问题；M0 确认后，同步更新 research 中所有标【M0】的项

---

## Phase 10: 来自 001 的配套任务

- [X] T045 在 `extension/src/core/uploader.ts` 和 `extension/src/core/binding.ts` 中处理 001 的 403 `FORBIDDEN_ROLE`：连接插件的是只读成员时，暂停全部同步，并在弹出面板中提示「当前账号是只读成员，请让管理员连接插件」；在 `extension/tests/e2e/us1-bind.spec.ts` 中补充这个用例（001 contracts/permissions.md）
  - 绑定和上传收到 403 FORBIDDEN_ROLE 时都记为只读成员，暂停全部同步，面板提示；e2e 用只读成员连接插件验证

---

## Dependencies & Execution Order

```text
003 T018–T027、Phase 10 ──▶ Phase 1 ──▶ Phase 2 ──▶ US1（MVP）──▶ US2 ──┬──▶ US3 ──▶ US4
                                                                      ├──▶ US5
                                                                      └──▶ US6（人工）──▶ Phase 9
```

- US2 依赖 US1 的适配器基础（T018）和绑定（T019）；US3、US4、US5 都依赖 US2 的 sync-runner（T024）。
- 以下任务都会修改 `binding.ts`，必须依次执行：T019、T036。
- 以下任务都会修改弹出面板，必须依次执行：T020、T025、T032（T035 中的进度显示也放在面板里，排在 T032 之后）。
- 以下任务都会修改 `adapters/pdd/allowlist.ts`，必须依次执行：T018、T022、T028。

## Parallel Examples

```text
# Phase 2：
T005 province | T006 strip rules | T007 storage | T008 adapter | T012 api-client | T013 remote-config | T014 errors-report

# US2 完成后：
T026 scheduler 测试 | T034 backfill 测试 | T028 realtime 适配器
```

## Implementation Strategy

1. **现在（M0）**：不执行任何任务。**这是整个项目风险最大的一环**，M0 期间优先用真实店铺摸清 T040 中列出的【M0】项，
   尤其是「后台请求能否成功导出」（决定 US3 能不能静默同步），以及录制脱敏后的接口响应。
2. **M0 通过后**：Phase 1–2（对着 mock-pdd）→ US1 → US2 → 用真实店铺跑通一次手动同步（**停下来验证**）→ US3 → US4 → US5 → US6 人工验收 → Phase 9。

## Notes

- 共 45 个任务（T045 是为 001 新增的配套任务）
- 适配器只允许调用读取类接口和「发起导出」；任何新接口都必须先登记到 allowlist，再通过 T039 的检查
- 日志、错误上报、IndexedDB 中都不能出现未脱敏的报表内容

---

## T043 验证记录（2026-09-28）

quickstart 第 1–2 节，用测试适配器 + 模拟后台（拼多多适配器等 M0）：

- 第 1 节：`pnpm --filter @pdd-profit/pdd-rules test` 14 个通过；`pnpm --filter @pdd-profit/extension test` 69 个通过（状态机、脱敏与自检、调度、回填、状态、允许清单、manifest 构建断言）
- 第 2 节：`pnpm --filter @pdd-profit/extension test:e2e` 18 个通过，约 10 分钟。场景 1、2、5、6、8、10 由 e2e 覆盖；3、4 和 7 的 disabledKinds 由单元测试覆盖（e2e 里等重试间隔太久、服务端配置是启动时的环境变量）；7 的 minVersion 由 e2e 覆盖；9 的实时推广由 e2e 和单元测试覆盖
- 与 quickstart 的差异：场景 2 的批次状态是 FORMAT_MISMATCH 而不是 SUCCEEDED——服务端还没有拼多多的 ReportSpec（003 等 M0），但个人信息检查照常执行，没有一个批次被 REJECTED_PII
- 第 3 节（四种浏览器人工验收）等拼多多适配器完成后按 extension/docs/acceptance-checklist.md 执行
