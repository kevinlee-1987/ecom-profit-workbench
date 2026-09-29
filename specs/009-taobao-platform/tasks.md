---
description: "Task list for 009-taobao-platform"
---

# Tasks: 淘宝 / 天猫平台接入

**Input**: Design documents from `/specs/009-taobao-platform/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: 需要写测试。这个功能会改动 001–008 的核心代码；每组改动**先写测试确认失败，再实现**。拼多多的现有单元、集成、golden、e2e 测试必须全部照过（plan Constraints）。

**⛔ 执行门控**：
- **排期**：PRD 路线图把淘宝适配放在第三阶段，什么时候开始由用户决定。
- **Phase 1–6 与 T041**：平台通用化，不依赖淘宝实测，也不依赖拼多多 M0（宪章允许 M0 前做框架类工作）；属于 PRD 路线图第三阶段，排期由用户决定。只用测试平台、测试适配器和模拟淘宝后台。
- **Phase 7（标【M0】）**：淘宝适配器、淘宝报表规则、淘宝与天猫的口径。要等淘宝版 M0 用 3 家以上真实店铺确认（research R12，宪章原则 VI）；在那之前不能用猜测值实现。

**依赖的现有功能**：001（店铺、绑定、转移）、002（插件引擎）、003（入库）、005（利润引擎）、006（看板）、007（体检推送）都已实现。

## Format: `[ID] [P?] [Story] Description`

- **[P]**：可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**：US1–US5，与 spec.md 对应

---

## Phase 1: Setup

- [X] T001 把 `packages/pdd-rules` 改名为 `packages/platform-rules`（包名 `@pdd-profit/platform-rules`），按 contracts/platform-rules.md 拆成两部分：
  - 通用：`scanPii`、`mergePii`、`PII`、`extractProvince`、`normalizeHeader`
  - 按平台：`rules/pdd.ts`，导出 `RULES_VERSION`、`COLUMNS`、`STRIP`，从现有 `src/index.ts` 搬过来，内容不变
  - 新增 `rulesFor(platform)`
  - 2026-09-28：用 git mv 改名，保留历史；淘宝的规则先放空（rules/taobao.ts，T034 填写）；插件的暂停暂时固定取拼多多的规则版本，T019 改为按平台

  同步修改所有引用：
  - `server/src/ingest/core/pii.ts`
  - `extension/src/core/strip.ts`、`extension/src/core/pauses.ts`（按平台取 `RULES_VERSION`）
  - `web/next.config.ts` 的 transpile 列表
  - server、extension、web 的 package.json

  原有测试全部照过。
- [X] T002 [P] 在 `packages/platform-rules/src/pii.ts` 的 `PII.contentPatterns` 中新增 `maskedName`（整格为 1–2 个汉字后跟 1–3 个 `*`），并在 `packages/platform-rules/tests/pii.test.ts` 补充测试：
  - 命中「张*」「欧阳**」「138****5678」
  - 不命中常见商品名、规格（如「T恤 *2件」「5*10cm」「买一送一**」）
  - 真实样本的误报率在 M0 测，见 T037
  - 双字前缀只认常见复姓，另加「姓 * 名」形式；「黑色*」「中*大码」等规格不误报

---

## Phase 2: Foundational（阻塞所有用户故事）

**Purpose**：数据结构、服务端平台注册表、报表规格按平台注册、费率覆盖按平台，这些是后面所有故事的前提。

- [X] T003 在 `server/prisma/schema.prisma` 中按 data-model §A 修改，执行 `prisma migrate dev --name platform_generalize`（一律用 migrate，不用 db push），手写迁移中的部分唯一索引 `Store_active_unique` 保持不变：
  - `Store.shopType String?`
  - `Order.lineNo String @default("")`，唯一键改为 `(storeId, orderNo, lineNo)`，已有行补 `''`
  - `FeeRule.shopType String?`，索引改为 `[tenantId, platform, shopType, feeKind]`
  - `IngestBatch.platform` 去掉默认值，新增 `shopType String?`
  - `ExtensionErrorReport.platform String`，唯一键加入 platform，已有行补 `'PDD'`
  - 非交互环境下 migrate dev 无法执行，改用 prisma migrate diff（schema 对 schema）生成迁移 20260928120000_platform_generalize，再 migrate deploy；Store_active_unique 未受影响
- [X] T004 [P] 编写 `server/tests/unit/platforms/registry.test.ts`，覆盖以下各点：
  - `platform('PDD')` 的子类、计划类型、店铺类型（空）与现有写死的值完全一致
  - `platform('TAOBAO')` 的店铺类型为 TAOBAO「淘宝」、TMALL「天猫」
  - 未注册的平台抛可读错误
  - `profit('PDD')` 与现有 `profitPlatform('PDD')` 返回相同的默认值和映射
  - `displayLabel(platform, shopType)` 对拼多多店返回「拼多多」，对淘宝平台的店返回「淘宝」或「天猫」
- [X] T005 实现 `server/src/platforms/{types,index,pdd,taobao}.ts`（research R2、data-model §B），依赖 T004：
  - `PlatformDescriptor`、`platform(p)`、`platforms()`、`displayLabel()`
  - 仅供测试的 `registerTestPlatform()`
  - `pdd.ts` 用 `adapters/pdd/*` 组装
  - `taobao.ts` 先只有 `label`、`shopTypes`；以下字段为空或占位并标【M0】，由 T035 填写：
    - `subKinds`（各类别为空数组，即没有子类）
    - `planTypes`
    - `profit()`：返回占位口径，淘宝店、天猫店相同，都标【M0 校准】，淘宝测试店可以走完利润计算：
      - 费率默认值为空，全部标未校准
      - 账单类型一律归入「未匹配流水」
      - 可退还的平台费为空
    - `feeLabel()`：用通用名称（与拼多多相同的费用项名称）
    - `registerReports`：不注册任何报表规格
- [X] T006 用注册表替换写死的拼多多差异，依赖 T005：
  - `server/src/ingest/services/upload.service.ts` 的 `SUB_KINDS`：按绑定的平台校验子类；门店不一致的提示改为不带平台名
  - `server/src/ingest/core/rows.ts` 的 `PlanType`、`server/src/profit/core/schemas.ts` 的计划类型：改为字符串，校验交给注册表
  - `server/src/ingest/services/promo-realtime.service.ts` 的计划类型枚举：按绑定平台的 `planTypes` 校验
  - `server/src/ingest/services/seller-message.ts` 的计划类型标签：来自注册表
  - 上传子类改为按绑定平台校验（在绑定校验之后），格式 /^[A-Z_]{1,32}$/

  拼多多的现有测试全部照过。
- [X] T007 [P] 编写 `server/tests/integration/ingest/registry-platform.test.ts`：
  - 用 `registerTestPlatform` 注册一个测试平台，它的 ORDER 规格与拼多多的 ORDER 规格同时存在；两个平台的批次各自用各自的规格解析
  - 同一平台按店铺类型注册覆盖规格时，天猫店的批次用覆盖规格，淘宝店用平台规格
  - 另覆盖：淘宝店在 M0 前没有子类，带子类上传返回 400
- [X] T008 修改以下文件，依赖 T003、T007：
  - `server/src/ingest/registry.ts`：键为 `平台[:店铺类型]:类别:子类`，查找时先带店铺类型、再不带
  - `server/src/ingest/jobs/process.ts`、`server/src/ingest/jobs/reparse.ts`：传入 `batch.platform`、`batch.shopType`
  - `upload.service.ts`：创建批次时从绑定复制 `shopType`
  - 入库过程中的告警（格式不符、未知列、个人信息拒收、解析失败）带上平台和店铺类型（FR-020）；在 T007 的测试中断言
  - order.sql.ts、collect-errors 的 ON CONFLICT 同步改为新唯一键
- [X] T009 [P] 编写 `server/tests/integration/profit/fee-override-platform.test.ts`，先确认在现有代码下失败：
  - 给拼多多设一条全租户费率覆盖，测试平台的店铺利润不受影响（research R6 的平台过滤修复）
  - 给某个店铺类型设覆盖，只影响这个类型的店
  - 匹配优先级：店铺 > 店铺类型 > 平台 > 默认值
  - 店铺 ID 用随机值，避免和以前的测试数据撞唯一键
- [X] T010 修改 `server/src/profit/platforms.ts`（改为通过注册表的 `profit(shopType)`），以及下面几处，依赖 T005、T009：
  - `server/src/profit/repo/inputs.repo.ts`：从店铺绑定取平台和店铺类型，不再用 `orders[0]` 和 `'PDD'` 兜底；租户覆盖查询加 `platform` 条件，按 `shopType` 匹配
  - `server/src/profit/jobs/unmatched-bills.ts`：同上
  - `server/src/profit/services/config.service.ts`：卖家在网页上设置的覆盖可以选店铺类型
  - `server/src/tenancy/store-lookup.ts`、`server/src/shared/tenancy/store-lookup.ts`：绑定信息带 `shopType`
  - profit/jobs/guard.ts 新增 guardStore 返回店铺画像（平台 + 店铺类型），recompute/rebuild/unmatched-bills 都从店铺画像取；网页设置覆盖时 shopType 只能和 allStores 一起用
- [X] T011 运行 `pnpm --filter @pdd-profit/server test:golden` 与全部集成测试，确认拼多多的利润结果逐单不变。
  - server 全部 569 通过（6 跳过）；platform-rules 18、extension 69、web 35 通过；tsc/lint 全部通过

**Checkpoint**：服务端已按平台区分，拼多多行为不变。

---

## Phase 3: User Story 1 - 绑定淘宝店或天猫店 (Priority: P1)

**Goal**：同一个租户能绑定淘宝平台的店，带店铺类型，和拼多多店在一个列表里。

**Independent Test**：quickstart §1 第 2 条。

- [X] T012 [P] [US1] 编写 `server/tests/integration/tenancy/bind-platform.test.ts`（contracts/api-changes.md §1）：
  - 绑定淘宝店、天猫店：带 shopType，列表中有 `platformLabel`
  - 淘宝不带 shopType、带不合法的 shopType、拼多多带 shopType：都返回 400
  - 已有有效绑定、类型变了：409 `SHOP_TYPE_CHANGED`；解绑原店后重新绑定成功，生成新店，原店的历史数据不变
  - 套餐上限按全部平台合计
  - 转移沿用冷却期规则
  - `store.bound`、`store.transferred` 事件带上平台和店铺类型
  - 现有代码里没有 store.bound 事件，不新增（没有消费方）：绑定的审计记录带平台和店铺类型；store.transferred 带 shopType。另覆盖：不同平台相同店铺 ID 各是各的店
- [X] T013 [US1] 修改 `server/src/tenancy/store.ts`，依赖 T005、T012：
  - 绑定和转移的请求体从注册表取合法平台
  - 按平台校验店铺类型
  - 保存 shopType，`StoreView` 带 `shopType` 和 `platformLabel`
  - 事件 payload 带上平台和店铺类型
  - 解绑过的店只在店铺类型相同时恢复原记录，类型变了建新店；转移时新店沿用原店的店铺类型；运营方批准的转移不需要传店铺类型

  同步修改 `web/app/api/stores/bind/route.ts`、`web/app/api/stores/transfer/route.ts` 的提示，去掉「拼多多」。
- [X] T014 [P] [US1] 修改 `web/app/api/admin/store-transfers/route.ts`（平台来自注册表）和 `web/app/(admin)/admin/page.tsx`（转移店铺时选择平台）；修改 `web/app/(app)/settings/stores/page.tsx`：表格新增「平台」列，文案不再写死拼多多。
  - 运营后台的平台选项写在页面里（拼多多 / 淘宝·天猫），服务端按注册表校验
- [X] T015 [US1] 插件：
  - `extension/src/core/adapter.ts`：`Platform = 'PDD' | 'TAOBAO'`；`DetectedStore.shopType?`
  - `extension/src/storage/types.ts`：`StoreBinding.platform` 放宽，新增 `shopType?`
  - `extension/src/core/binding.ts`：
    - 刷新绑定时保留所有已支持平台，不再只留拼多多
    - `bindingFor(platform, platformStoreId)` 按平台加店铺 ID 查找
    - `bind`、`transfer` 发送适配器的平台和识别到的 shopType
  - 插件新增 SHOP_TYPE_CHANGED 结果，弹出面板显示服务端提示；extension 72 通过

  同时新建 `extension/tests/unit/binding.test.ts`：两个平台出现相同的店铺 ID 时不会串。

**Checkpoint**：服务端和插件都能绑定淘宝平台的店。

---

## Phase 4: User Story 2 - 同一个浏览器里同时同步两个平台 (Priority: P1)

**Goal**：插件同时启用拼多多和淘宝的适配器，各自识别、各自同步，互不影响。

**Independent Test**：quickstart §1 第 3、4、5 条。

- [X] T016 [P] [US2] 新建模拟淘宝后台 `extension/tests/mock-taobao/server.ts`（端口 3298，接口和列名都是虚构的）：
  - 卖家中心和阿里妈妈两个独立的登录 Cookie
  - Cookie 中带店铺类型（淘宝店 / 天猫店）
  - 四类报表的导出、查询、下载，报表里含打码的买家姓名和电话
  - 故障开关：`sellerLoginExpired`、`alimamaLoginExpired`、`riskControl`、`switchStore`、`rateLimit`
  - 接口和字段虚构；导出接口路径用 export（allowlist 测试把 create 视为写入类）；查询参数用 task=
- [X] T017 [P] [US2] 新建淘宝测试适配器 `extension/src/adapters/mock-taobao/index.ts`：
  - 对接 T016；推广类的 `loginScope = 'alimama'`，其余为 `'seller'`
  - `detectStore` 返回 shopType
  - 四类报表都不带子类（M0 前淘宝平台没有子类，服务端按平台注册表校验）；`fetchRealtimePromo` 返回 `null`（不支持）
  - 只在 development / e2e 构建中注册，生产包中没有它的代码
  - `wxt.config.ts` 的 e2e 构建加上模拟淘宝后台的域名
  - 登录范围 seller（主）/ alimama；loginScopes 给出各范围的显示名和登录入口
- [X] T018 [P] [US2] 编写插件单元测试 `extension/tests/unit/multi-platform.test.ts`（同时注册拼多多和淘宝两个测试适配器）：
  - 两个平台各自识别店铺、各自发起一轮；同一平台的店铺锁互不影响
  - 淘宝卖家中心登录过期：只跳过淘宝，拼多多照常
  - 阿里妈妈登录过期：只跳过淘宝推广
  - 淘宝某类暂停：拼多多同名类别照常
  - `disabledKinds` 为 `TAOBAO/PROMO` 时只停淘宝推广，为 `PROMO` 时两个平台都停
  - `RISK_CONTROL`：这一类暂停，提醒去后台手动验证，并上报
  - 旧版本存下的 `platformLogin` 单值、没有 platform 的任务，读取时按拼多多补齐
  - 7 个用例全部通过
- [X] T019 [US2] 插件引擎改为多平台（research R7、R8），依赖 T015、T018：
  - `extension/src/core/adapter.ts`：适配器按平台注册，提供 `getAdapter(platform)`、`adapters()`；`TargetInfo.loginScope`；`checkLogin(scope)`
  - `extension/src/storage/types.ts`：`SyncJob.platform`；`platformLogin` 按平台和登录范围记录
  - `extension/src/core/sync-runner.ts`：`precheck(platform)`，每个平台各自发起一轮；`step()` 按 `job.platform` 取适配器；按任务的登录范围检查登录
  - `extension/src/core/scheduler.ts`：每个闹钟遍历所有平台；登录恢复按平台检测
  - `extension/src/core/realtime.ts`：遍历所有平台
  - `extension/src/core/controller.ts`：按平台返回识别到的店铺
  - `extension/src/core/status.ts`：提醒按平台和登录范围给出入口
  - `extension/src/entrypoints/background.ts`：注册所有适配器；回填按绑定的平台取适配器
  - `extension/src/core/pauses.ts`：按平台取规则版本
  - 适配器按平台注册；平台没有绑定的店时不检查登录、不提醒；登录状态存 platformLogins['平台/范围']，旧版 platformLogin、pendingRound、没有 platform 的任务和绑定读取时升级；回填每个平台各发起一段

  002 的现有单元测试和 e2e 全部照过。
- [X] T020 [US2] 新增错误码 `RISK_CONTROL`：
  - 插件：`extension/src/core/adapter.ts`、`sync-runner.ts`（暂停这一类，附后台入口）、`status.ts`（卖家能读懂的原因）
  - 服务端：`server/src/ingest/services/collect-errors.service.ts` 的错误码清单
  - RISK_CONTROL 与改版一样暂停这一类（PAUSED_FORMAT），提醒附「去后台验证」入口；同步轮次的错误码也接受
- [X] T021 [US2] 错误上报和远程配置按平台（contracts/api-changes.md §2）：
  - 服务端错误上报：
    - `server/src/ingest/services/collect-errors.service.ts` 接受可选的 `platform`，缺省按拼多多，合并计数与告警都带平台
    - `server/src/ingest/services/extension-config.service.ts` 的 `disabledKinds` 支持 `平台/类别[:子类]`
  - 插件：
    - `extension/src/core/errors-report.ts` 上报 platform
    - `extension/src/core/remote-config.ts` 的 `isKindDisabled(cfg, platform, kind, subKind)`
  - 错误上报带了店铺时平台必须与店铺所在平台一致

  同时补充 `server/tests/integration/ingest/extension-endpoints.test.ts` 的测试用例（错误上报与远程配置）。
- [X] T022 [US2] 上传带平台：
  - `server/src/ingest/services/upload.service.ts` 接受可选的 `platform` 字段，与绑定不一致时返回 409 `PLATFORM_MISMATCH`（FR-019）
  - `extension/src/core/api-client.ts` 与 `sync-runner.ts` 在上传时带上平台
  - 同时补充 `server/tests/integration/ingest/us1-order.test.ts` 的用例
- [X] T023 [US2] 弹出面板按平台分组（FR-009）：
  - `extension/src/entrypoints/popup/App.tsx` 每个平台一张卡片：识别到的店铺、绑定按钮、各类报表状态、这个平台的登录提醒（按登录范围给入口）
  - 插件名称和文案改为不带平台名（暂用「电商利润助手」）：`wxt.config.ts`、`popup/index.html`、`status.ts`、`store/listing.md`
  - 面板只显示绑定过、识别到或登录着的平台（卖家不用的平台不打扰）；都没有时显示各平台的登录入口；提醒合在一起，多平台时标上平台；商店描述在淘宝适配器上线前仍只写拼多多
- [X] T024 [US2] 编写插件 e2e `extension/tests/e2e/multi-platform.spec.ts`（启动模拟拼多多后台和模拟淘宝后台，连真实服务端）：
  - 两个平台各绑定一家店（淘宝那家为天猫店）
  - 立即同步：两个平台都成功，服务端的批次都落在各自店铺名下
  - 淘宝卖家中心登录过期：只有淘宝提醒，拼多多照常
  - 阿里妈妈登录过期：只有推广跳过
  - `RISK_CONTROL`：面板提示去后台验证，点「重试」后恢复
  - 淘宝店绑定后开始回填，面板显示回填进度（FR-016）
  - 4 个用例通过；002 的 e2e 全部照过（us3、us4 读取登录状态改为 platformLogins）

**Checkpoint**：同一个浏览器里两个平台同时工作，互不影响。

---

## Phase 5: User Story 4 - 在看板上一起看两个平台的利润 (Priority: P2)

**Goal**：看板支持平台筛选和标识，费用项按平台显示，订单支持多行。

**Independent Test**：quickstart §1 第 7、8、9 条。

- [X] T025 [P] [US4] 编写利润引擎的订单行测试 `server/tests/unit/profit/order-lines.test.ts`：
  - 一笔两行的订单：账单流水按两行的成交收入比例分摊（最大余数法），两行利润之和等于整单
  - 流水能按子订单号对上时直接对应，不分摊
  - 只有一行的订单（拼多多）结果与改动前完全一致
  - 同一个商家编码同时出现在拼多多店和淘宝店的订单中，两边都匹配到这条成本，按生效日期取值（FR-025）；补在 `server/tests/unit/profit/match-cost.test.ts`
- [X] T026 [US4] 订单行（research R5），依赖 T003、T025：
  - `server/src/ingest/writers.ts`、`server/src/ingest/repo/order.sql.ts`：`lineNo` 写入与去重
  - `ReportSpec` 可以提供子订单号列，没有时为空字符串
  - `server/src/profit/core/reconcile.ts` 与 `server/src/profit/repo/inputs.repo.ts`：按订单号把流水分摊到行
  - `OrderProfit` 冗余 `lineNo`
  - `server/src/profit/services/profit-query.service.ts` 的 `orderTrace`：返回 `lines[]`
  - 流水分摊为纯函数 profit/core/order-lines.ts（流水带子订单号时直接对应，BillFlow 暂不加列，等 M0）；订单追溯顶层字段保持第一行，另返回 lines[]；另补集成测试 profit/order-lines.test.ts 和入库的多行测试
- [X] T027 [P] [US4] 编写 `server/tests/integration/dashboard/platform-filter.test.ts`：
  - 拼多多店、淘宝店、天猫店各一家（测试平台 + 固定的日汇总数据）
  - `platform=TAOBAO` 只统计淘宝平台的两家店；与 `stores` 取交集；交集为空时返回空结果
  - 按店拆分的行带 `platformLabel`
  - 费用项带 `feeLabel`，淘宝店和天猫店可以不同
  - 多店汇总等于各店之和
  - 测试平台 TESTDASH（店铺类型甲、乙，技术服务费叫法不同）
- [X] T028 [US4] 服务端看板支持平台（contracts/api-changes.md §3），依赖 T027：
  - `web/lib/dashboard/route.ts`、`server/src/dashboard/filter.ts`：解析 `platform` 参数，与 `stores` 取交集
  - `server/src/dashboard/services/*`：按店拆分的行加 `platformLabel`
  - 费用明细加 `feeLabel`：来自注册表，按店铺的平台和店铺类型
  - `server/src/dashboard/services/export.ts`：导出的 Excel 加「平台」列
  - platform 与 stores 取交集在看板鉴权时完成；费用项名称：所选店铺平台和店铺类型相同时用它的叫法，否则通用名称；订单列表和订单追溯的费用项带 feeLabel；保本 ROI 的计划类型名称来自注册表（planTypeLabel）
- [X] T029 [US4] 看板页面：
  - `web/components/dashboard/FilterBar.tsx`：平台选择（全部 / 拼多多 / 淘宝），店铺选择器标出平台
  - `web/lib/dashboard/labels.ts`：费用项和计划类型的名称改为用接口返回的显示名
  - `web/app/(app)/dashboard/orders/[storeId]/[orderNo]/page.tsx`：显示多行
  - 以下页面的文案不再写死拼多多：`web/components/NoStore.tsx`、`web/components/dashboard/AlertStack.tsx`、`web/app/(app)/settings/devices/page.tsx`
  - 平台选择只在绑定了不止一个平台时显示；店铺来自不止一个平台时才标出平台，单平台租户页面不变
- [X] T030 [US4] web e2e：
  - 在 `server/tests/fixtures/dashboard/seed.ts` 中新增混合平台租户：拼多多、淘宝、天猫各一家店，有日汇总数据
  - 编写 `web/tests/e2e/dashboard/platform.spec.ts`：
    - 平台筛选后数字正确
    - 店铺选择器有平台标识
    - 订单追溯显示两行订单
    - 平台筛选切换后 2 秒内显示结果（SC-006，门槛做法与现有看板首屏用例相同）
  - web e2e 21 个全部通过；平台切换 309ms（next dev，预算 6 秒，与首屏用例相同做法）

**Checkpoint**：一个租户在同一个看板里看两个平台的店。

---

## Phase 6: User Story 5 - AI 体检和推送覆盖淘宝店 (Priority: P3)

**Goal**：体检报告标出平台；文案与提示词不再写死拼多多。

**Independent Test**：quickstart §1 第 10 条。

- [X] T031 [P] [US5] 补充测试：
  - `server/tests/unit/diagnosis/render.test.ts`、`server/tests/unit/push/templates.test.ts`：报告和推送的文案中不含「拼多多」，按店铺的平台显示
  - `server/tests/integration/diagnosis/us1-run.test.ts`：混合平台租户的报告按店分节，每节带 `platformLabel`；发给模型的内容中店铺名是代号，平台名保留
- [X] T032 [US5] 修改以下文件，依赖 T031：
  - `server/src/diagnosis/report/template.ts`（`roi.lossPlans`、`data.syncStale` 的句式）
  - `server/src/diagnosis/llm/prompt.ts`：系统提示词不写死平台，升级 `PROMPT_VERSION`
  - `server/src/push/templates/index.ts`：同步过期推送
  - 报告的店铺小节加 `platformLabel`
  - `web/components/diagnosis/ReportView.tsx`、`web/components/diagnosis/DiagnoseEntry.tsx`
  - 发给模型的每条结论带 platform（店铺所在平台），店铺名仍是代号；PROMPT_VERSION 升为 diagnosis-2026-09-28；体检历史和报告返回 stores[{name, platformLabel}]，店铺来自不止一个平台时店名后标出平台；同步过期推送按店铺平台提示后台

**Checkpoint**：平台通用化完成（Phase 1–6），拼多多行为不变，测试平台端到端可用。

---

## Phase 7: User Story 3 - 淘宝四类报表的采集与口径 (Priority: P2)【M0】

**Goal**：淘宝和天猫的真实店铺能绑定、同步、算利润。

**⛔ 本阶段全部依赖淘宝版 M0**，没有真实（脱敏）样本前不执行。

**Independent Test**：quickstart §2。

- [ ] T033 [US3] 【M0】实现插件的淘宝适配器 `extension/src/adapters/taobao/`：
  - `hosts.ts`：卖家中心、天猫商家后台、阿里妈妈的具体域名
  - `endpoints.ts`
  - `allowlist.ts`：只包含读取和发起导出；生意参谋只登记本店自有数据页面
  - `store.ts`：识别店铺 ID、名称、店铺类型
  - 两个登录范围的 `checkLogin`
  - `reports/{order,bill,promo,product}.ts`
  - `realtime.ts`
  - 风控提示识别为 `RISK_CONTROL`

  同时编写 `extension/tests/unit/adapters/taobao/*.test.ts`，读取 `m0-validation/samples/taobao-responses/`（不进 git，没有时跳过）。
- [ ] T034 [P] [US3] 【M0】在 `packages/platform-rules/src/rules/taobao.ts` 中定义淘宝的 `COLUMNS`、`STRIP`、`RULES_VERSION`：两类店铺格式不同时用 `byShopType`。同时编写 `packages/platform-rules/tests/taobao.test.ts`：对脱敏样本应用 STRIP 后，`scanPii` 不命中（打码形式也算）。
- [ ] T035 [US3] 【M0】实现服务端 `server/src/adapters/taobao/`：
  - `fee-defaults.ts`：淘宝店、天猫店两套，全部 `calibrated: false`
  - `bill-type-map.ts`、`refund-type-map.ts`、`order-status-map.ts`

  填写 `server/src/platforms/taobao.ts` 的 `subKinds`、`planTypes`、`profit()`、`feeLabel()`；按需在 `server/src/profit/core/types.ts` 的 `FEE_KINDS` 中增加淘宝费用项（data-model §E）。
- [ ] T036 [US3] 【M0】实现淘宝的报表规格 `server/src/adapters/taobao/reports/*.ts`：子订单号列、订单级优惠的分摊依据、阿里妈妈多店数据的过滤；推广报表标明成交额的统计口径和归因周期（FR-024）。同时编写 `server/tests/unit/adapters/taobao/*.test.ts`（脱敏样本，不进 git；合成的 fixture 进 git）。
- [ ] T037 [US3] 【M0】用淘宝版 M0 的脱敏样本测打码姓名规则的误报率，结果记录在 `m0-validation/`；需要调整时同时升级两个平台的规则版本。
- [ ] T038 [US3] 【M0】新增淘宝和天猫的利润金样本 `server/tests/golden/taobao/`：3 家以上真实店铺的月度利润，与 Excel 模板的结果差异不超过 1%（SC-004）。
- [ ] T039 [US3] 【M0】`extension/src/adapters/hosts.ts` 加入淘宝域名；更新 `extension/tests/unit/manifest.test.ts`，只增加淘宝相关的具体域名。`extension/tests/unit/allowlist.test.ts` 覆盖淘宝适配器，并断言没有生意参谋的市场、行业、竞品页面（FR-012）。
- [ ] T040 [US3] 【M0】在 `extension/src/entrypoints/background.ts` 中注册淘宝适配器；按 quickstart §2 在 Chrome 和一个指纹浏览器中人工验收，并给一家新绑定淘宝店的 90 天回填计时（SC-007）；结果记录到本文件末尾。

---

## Phase 8: Polish & Cross-Cutting

- [X] T041 [P] 编写淘宝版 M0 实测清单 `m0-validation/taobao-checklist.md`（research R12 的待确认项），格式与现有 `m0-validation/checklist.md` 相同：
  - 每一项写明现在的假设，以及确认后要改的文件
  - 待确认项：域名、导出方式、能否后台请求、列名、子订单与账单的对应、订单级优惠、费率与账单类型、推广工具与 ROI 口径、生意参谋可读页面、阿里妈妈是否独立登录、打码形式
  - 另记（代码审查）：多商品订单在看板上的订单数会多算，记在清单 C11，淘宝适配时再改
- [X] T042 同步修改各功能的文档：
  - 001 `data-model.md`（Store.shopType）、`contracts/http-api.md`、`contracts/events.md`
  - 002 `contracts/platform-adapter.md`、`contracts/server-api.md`、`contracts/pdd-rules.md`（改为指向 platform-rules）、`data-model.md`
  - 003 `contracts/report-spec.md`、`data-model.md`（Order.lineNo、IngestBatch.shopType、ExtensionErrorReport.platform）
  - 005 `data-model.md`（FeeRule.shopType、按平台的口径）
  - 006 与 007 的相关章节
  - `server/src/ingest/README.md`、`server/src/profit/README.md`、`extension/README.md`
  - 001、002、003、005、006、007 的 data-model 与契约文档，以及 ingest / profit / extension 三个 README，共 22 个文件；002、003 的 plan、research、tasks 等历史记录里的 pdd-rules 说法未改
- [X] T043 PRD 同步（本地与线上，改动先经用户确认）：「数据采集方案」和「利润口径」补充淘宝平台与店铺类型；路线图中淘宝适配的状态。
  - 用户 2026-09-29 确认；本地版与线上版（rev 35）同步：路线图、数据采集方案 3 条、利润口径 2 条、待验证说明淘宝口径未校准
- [X] T044 按 quickstart §1 逐项验证，结果记录到本文件末尾。
  - 见文末验证记录
- [X] T045 运行 `/code-review high` 和安全审查（涉及多租户、平台隔离、买家信息、插件权限），修复发现的问题；审查按次计费，先经用户确认。
  - /code-review high（5d50206..d125da7）报 10 条，已全部修复：按单收取的费用按行分摊；看板记住平台选择；打码姓名只认常见姓氏（RULES_VERSION 升 2026-09.1）；其他租户名下的店转移时用本次识别的店铺类型；多行订单的表格 key；重新解析沿用店铺类型；平台名不算泄露；面板和运营后台的平台名来自适配器与注册表；插件平台清单用 RULE_PLATFORMS；报告与订单追溯去掉重复查询。另接上了 registerPlatformReports

---

## Dependencies & Execution Order

```text
Phase 1 ──▶ Phase 2 ──┬──▶ US1 (Phase 3) ──▶ US2 (Phase 4) ──┐
                      ├──▶ US4 (Phase 5) ─────────────────────┼──▶ Phase 8（T042、T044、T045）
                      └──▶ US5 (Phase 6) ─────────────────────┘
T041（随时可写）──▶ 淘宝版 M0 ──▶ US3 (Phase 7) ──▶ T043
```

- US2 依赖 US1 的插件绑定改动（T015）。
- US4、US5 只依赖 Phase 2，可以和 US1、US2 并行。
- US3 依赖 Phase 1–6 全部完成，并且依赖淘宝版 M0。
- 以下任务会改同一个文件，必须依次执行：
  - `extension/src/core/adapter.ts`：T015、T019、T020
  - `server/src/ingest/services/upload.service.ts`：T006、T008、T022
  - `server/src/profit/repo/inputs.repo.ts`：T010、T026
  - `server/src/platforms/taobao.ts`：T005、T035

## Parallel Examples

```text
# Phase 2：
T004 注册表测试 | T007 注册表按平台测试 | T009 费率覆盖测试

# Phase 2 完成后：
US1（T012–T015）| US4 的 T025、T027 | US5 的 T031

# US2 开始时：
T016 模拟淘宝后台 | T017 淘宝测试适配器 | T018 多平台单元测试
```

## Implementation Strategy

1. **MVP**：Phase 1–4，也就是 US1 + US2。完成后插件能在同一个浏览器里同时绑定和同步两个平台，服务端按平台入库；用测试适配器验证。
2. **增量**：
   - US4：看板平台筛选和订单行
   - US5：体检推送文案
3. **淘宝版 M0 之后**：US3，接入真实淘宝店，用金样本校准口径。
4. **全程守住拼多多**：每个阶段结束都跑一遍拼多多的全部测试，拼多多的利润结果必须逐单不变。

## 验证记录（T044，2026-09-29）

按 quickstart §1 逐项验证，全部用自动化测试覆盖，在最终代码上运行：server 单元 + 金样本 + 集成 593（6 跳过）、web 单元 36、web e2e 21、插件单元 79、插件 e2e 22、platform-rules 18，全部通过。

| # | 项 | 结果 | 对应测试 |
|---|---|---|---|
| 1 | 拼多多不受影响 | 通过：001–008 的现有测试全部照过；拼多多金样本与利润集成测试结果不变 | server golden / integration，web e2e，插件 e2e（002 原有用例） |
| 2 | 绑定淘宝店、天猫店 | 通过：平台 TAOBAO、店铺类型 TAOBAO / TMALL，显示名「淘宝」「天猫」，套餐店铺数合计 | `tenancy/bind-platform.test.ts`、插件 e2e `multi-platform.spec.ts` 用例 1 |
| 3 | 同一个浏览器同时同步 | 通过：两家店各有批次、互不串店；淘宝卖家中心过期只提醒淘宝；阿里妈妈过期只跳过推广 | 插件单元 `multi-platform.test.ts`、插件 e2e 用例 1–3 |
| 4 | 远程停用 | 通过：TAOBAO/PROMO 只停淘宝推广，PROMO 两个平台都停；环境变量格式校验 | 插件单元 `multi-platform.test.ts`、`ingest/extension-endpoints.test.ts` |
| 5 | 风控 | 通过：这一类暂停，面板提示去后台验证，服务端收到 RISK_CONTROL 上报；点「重试」恢复 | 插件单元、插件 e2e 用例 4、`extension-endpoints.test.ts` |
| 6 | 报表规格按平台 | 通过 | `ingest/registry-platform.test.ts`、`unit/platforms/registry.test.ts` |
| 7 | 订单行 | 通过：流水按两行成交收入分摊，两行结算净额之和等于整单；按单收取的面单也按行分摊；订单追溯列出两行 | `unit/profit/order-lines.test.ts`、`integration/profit/order-lines.test.ts`、web e2e `dashboard/platform.spec.ts` |
| 8 | 费率覆盖 | 通过：拼多多覆盖不影响其他平台；店铺类型覆盖只影响这个类型 | `integration/profit/fee-override-platform.test.ts` |
| 9 | 看板 | 通过：platform 与店铺取交集、合计等于各店之和、店铺选择器和表格标出平台、费用项按平台和店铺类型显示；平台切换 320 ms（next dev） | `integration/dashboard/platform-filter.test.ts`、web e2e `dashboard/platform.spec.ts` |
| 10 | 体检与推送 | 通过：报告的店铺带平台标识（报告按问题分条，没有按店分节，店铺列表带 platformLabel）；发给模型的内容里店铺是代号、平台名保留；推送文案不写死拼多多 | `integration/diagnosis/us1-run.test.ts`、`unit/diagnosis/render.test.ts`、`unit/push/templates.test.ts` |

已知限制：多商品订单在看板上的订单数按商品行计，店铺合计会多算（拼多多一单一个商品不受影响），记在 `m0-validation/taobao-checklist.md` C11，淘宝适配时改。
