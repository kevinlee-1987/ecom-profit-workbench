# Research: 淘宝 / 天猫平台接入

**Feature**: 009-taobao-platform | **Date**: 2026-09-28

标 **【M0】** 的项要等「淘宝版 M0」用真实店铺确认；其他项不依赖淘宝实测。
现状盘点（2026-09-28）：代码中凡是「只有拼多多」的假设，都列在 R1–R12 的「现状」里，附文件位置。

---

## R1. 平台与店铺类型的建模

- **Decision**:
  - 平台仍是字符串，取值 `PDD` | `TAOBAO`，由服务端平台注册表（R2）给出合法取值。
  - `Store` 新增 `shopType`：
    - 淘宝平台必填：`TAOBAO` | `TMALL`
    - 拼多多为空
  - 插件识别后随绑定请求上报 `shopType`；服务端校验它是该平台允许的取值。
  - 店铺类型之后不能改：同一家店铺如果变成另一种类型，按新店处理（spec Edge Cases）。
  - 只有一种类型的平台（拼多多），`shopType` 为空。
- **Rationale**: spec Clarifications——淘宝和天猫是同一个平台，差别只在费用口径。放在店铺上，费率、账单映射、显示名称都能按「平台 + 店铺类型」取。
- **现状**：
  - `Store` 没有店铺类型（schema:920）。
  - 绑定和转移的请求体都是 `z.enum(['PDD'])`（tenancy/store.ts:89、:180；web admin/store-transfers:9）。
  - `IngestBatch.platform` 默认 `"PDD"`（schema:56）。
- **Alternatives**:
  - TAOBAO、TMALL 作为两个平台：插件要做两套一样的采集，不采用（spec Clarifications）。
  - 店铺类型放在订单上：一家店所有订单的类型都一样，冗余。

## R2. 服务端平台注册表

- **Decision**: 新建 `server/src/platforms/`，每个平台注册一个描述，业务代码只通过注册表取平台差异（宪章原则 V）。描述内容：
  - `platform`、`label`（「拼多多」「淘宝」）
  - `shopTypes`：店铺类型、各自的显示名（「淘宝」「天猫」）；只有一种类型时为空
  - `subKinds`：每类报表允许的子类，替代 upload.service 中写死的 `SUB_KINDS`
  - `planTypes`：推广计划类型及显示名，替代 `PlanType = FULL_SITE | SEARCH | SCENE`
  - `profit(shopType)`：费率默认值、可退还的平台费、账单类型映射、退款类型映射，替代 profit/platforms.ts
  - `feeLabels(shopType)`：费用项在这个平台、这种店铺类型下的显示名
  - `registerReports(registry)`：注册这个平台的报表规格（R3）

  现有 `adapters/pdd/*` 保持文件位置不变，由 `platforms/pdd.ts` 组装；新增 `adapters/taobao/*` 和 `platforms/taobao.ts`。
- **Rationale**: 拼多多的差异现在散在多个地方，加第二个平台前先收拢到一处，否则会在各处出现按平台的 if-else：
  - upload.service 的 `SUB_KINDS`
  - rows.ts 的 `PlanType`
  - promo-realtime 的计划类型枚举
  - profit/platforms.ts
  - web 的标签
- **Alternatives**: 每处各自加一个 Map，改动少，但以后加抖店还要再找一遍所有地方，所以不采用。

## R3. 报表规格按平台注册

- **Decision**:
  - `ReportRegistry` 的键改为 `平台:类别:子类`。
  - 查找顺序：先找 `平台:店铺类型:类别:子类`（用于淘宝版 M0 发现两类店铺格式不同时），找不到再用 `平台:类别:子类`。
  - `process.ts`、`reparse.ts` 传入批次的平台和店铺类型；`ReportSpec` 已有 `platform` 字段，现在用于注册键。
- **现状**：注册表的键是 `类别:子类`（ingest/registry.ts:37），第二个平台注册订单规格时会覆盖拼多多的。
- **Alternatives**: 每个平台一个注册表实例。调用方要先选实例，查找链路更长，不采用。

## R4. 共享规则包按平台拆分

- **Decision**: `packages/pdd-rules` 改名为 `packages/platform-rules`（`@pdd-profit/platform-rules`），分成两部分：
  - **通用部分**，所有平台共用，插件自检和服务端拒收都调用：
    - `scanPii`、`mergePii`、`PII`
    - `extractProvince`、`normalizeHeader`
  - **按平台**，`rules/pdd.ts`、`rules/taobao.ts` 各自导出：
    - `COLUMNS`、`STRIP`
    - `RULES_VERSION`：每个平台各一个，改淘宝规则不会让拼多多插件的暂停自动解除
  - 插件的 `pauses.ts` 按平台取对应的 `RULES_VERSION`。

  个人信息规则补充打码形式：
  - 手机号 `1[3-9]\d\*{4}\d{4}` 已有
  - 新增整格匹配的打码姓名（1–2 个汉字后跟 1–3 个 `*`）
  - 打码的地址由地址列整列去掉来覆盖

  淘宝真实样本的误报率在 M0 测。
- **Rationale**: 买家信息的定义必须全平台一致（宪章原则 I）；列名是各平台自己的。现在的包名会误导后来的人以为只能放拼多多。
- **Alternatives**: 保留包名、在里面加 taobao 目录。改名的改动是机械的，只涉及 import 路径，所以选改名。

## R5. 订单行（子订单）

- **Decision**:
  - `Order` 新增 `lineNo`（子订单号），唯一键由 `(storeId, orderNo)` 改为 `(storeId, orderNo, lineNo)`。
    - 拼多多一笔订单只有一个商品，`lineNo` 取空字符串，已有数据迁移时补空字符串。
  - 利润本来就按 `Order.id` 计算，一行一份结果，不用改。
  - 账单流水只能对到订单号（`BillFlow.orderNo`）。
    - 一笔订单有多行时，流水金额按各行的成交收入比例分摊到行，用最大余数法，和推广费分摊一样。
    - 淘宝账单是否有子订单号可以直接对应【M0】；如果有，直接对应、不分摊。
  - 订单级的优惠和运费，按同样的比例分摊到行【M0 确认报表里是否已按行拆好】。
  - 看板的订单追溯页（按订单号）列出这笔订单的所有行。
- **Rationale**: spec Edge Cases「子订单」。结构调整不依赖淘宝实测，拼多多上可以先用单行跑通；分摊依据等 M0 回写。
- **现状**：
  - `@@unique([storeId, orderNo])`（schema:166）
  - 订单追溯路由 `/orders/[storeId]/[orderNo]` 假定一笔订单一行
- **Alternatives**:
  - 淘宝订单按主订单合并成一行：会丢掉商品维度，SKU 排行和保本 ROI 都不准，不采用。
  - 另建子订单表：所有下游都要改，不采用。

## R6. 利润口径按「平台 + 店铺类型」

- **Decision**:
  - `profit(shopType)` 返回这种店铺类型的费率默认值和映射。
  - `inputs.repo` 从店铺绑定取平台和店铺类型，不再从 `orders[0]` 推断，也不再回落到 `'PDD'`（inputs.repo.ts:97、unmatched-bills.ts:26）。
  - **修复**：租户覆盖费率的查询按平台过滤（inputs.repo.ts:107 现在不带平台条件）。
  - `FeeRule` 新增可空的 `shopType`：为空表示这个平台的所有店铺类型，有值时只对该类型生效；匹配时先店铺、再店铺类型、再平台。
  - 淘宝可能需要新的费用项【M0】：支付手续费、花呗分期手续费、淘宝客佣金、积分等。
    - `FeeKind` 在数据库里是字符串，不需要迁移；只加到 `FEE_KINDS` 和平台的费用项名称里。
    - 是否算「平台费」（退款时能否退还）由平台描述的 `refundableFeeKinds` 决定。
  - 所有淘宝默认值带 `calibrated: false` 和【M0 校准】（宪章原则 VI）。
- **Rationale**: FR-021、FR-022、FR-027。
- **Alternatives**: 天猫按类目的佣金放进 `FeeRule` 的类目覆盖。机制已存在（`categoryId`），默认值等 M0 填。

## R7. 插件同时启用多个平台

- **Decision**:
  - 适配器注册改为按平台保存的表（`registerAdapter` / `getAdapter(platform)` / `adapters()`）；`PlatformAdapter.platform` 为 `'PDD' | 'TAOBAO'`；`DetectedStore` 带 `shopType`。
  - 各项改动：
    - `SyncJob` 新增 `platform`，`step()` 按它取适配器。
    - `precheck(platform)`：按平台检查登录、识别店铺、找绑定。
    - 调度的每个闹钟遍历所有已注册的平台，各自发起一轮。
    - 店铺锁仍按 `storeId`，两个平台的店可以同时同步（FR-006）。
    - 绑定缓存保留所有平台，按 `(platform, platformStoreId)` 查找（现在只保留拼多多，且只按店铺 ID 查，binding.ts:32、:38）。
    - `platformLogin` 改为按平台、按登录范围分别记录（R8）。
    - 面板按平台分组显示已识别的店铺、绑定、同步状态和提醒（FR-009）。
    - 错误上报带上平台，服务端的合并计数也按平台分开（`ExtensionErrorReport` 唯一键加 platform）。
  - 远程配置 `disabledKinds` 支持 `平台/类别[:子类]`（例如 `TAOBAO/PROMO`）；不带平台前缀的仍按原来的格式，对所有平台生效。服务端的格式校验同步放宽。
  - 插件名称和文案改为不带平台名：暂用「电商利润助手」，正式产品名 M2 前确定。
- **Rationale**: FR-005 到 FR-009。002 的引擎按店铺隔离状态（锁、暂停、任务键都以 storeId 开头），只需要把「只有一个适配器」的假设去掉。
- **Alternatives**: 每个平台一个独立插件。卖家要装两个插件、登录两次，不采用。

## R8. 同一平台内的多个登录范围（阿里妈妈）

- **Decision**:
  - `TargetInfo` 新增 `loginScope`：淘宝的订单、账单、商品为 `seller`（卖家中心），推广为 `alimama`【M0 确认是否独立登录】。
  - `checkLogin(scope)` 分范围检查：
    - 某个范围过期，只跳过用到这个范围的类别，其他类别照常（spec US3-3）。
    - 提醒给出这个范围的登录入口。
  - 拼多多只有一个范围（`default`），行为不变。
- **Rationale**: 阿里妈妈与卖家中心是两个后台，登录状态可能不同步。

## R9. 平台风控与验证码

- **Decision**:
  - `AdapterError` 新增错误码 `RISK_CONTROL`：遇到验证码、滑块或风控提示时抛出。
  - 引擎的处理：
    - 暂停这一类
    - 提醒「请在后台手动完成验证」，附上后台入口
    - 上报错误
  - 卖家处理后点「重试」恢复，插件不自动处理（FR-015）。
  - 服务端 collect-errors 的错误码清单加 `RISK_CONTROL`。
- **Rationale**: 与 002 research R3「不逆向、不伪造、不规避平台检测」一致；淘宝的风控比拼多多更常见。

## R10. 看板的平台筛选与标识

- **Decision**:
  - 筛选参数新增 `platform`（`ALL` | `PDD` | `TAOBAO`），和店铺选择取交集，默认 `ALL`。
  - 店铺选择器、按店拆分的表格、订单追溯、导出的 Excel 里，店铺名旁边标「拼多多」「淘宝」「天猫」（R2 的显示名）。
  - 费用项名称按订单所在店铺的平台 + 店铺类型显示（FR-027）。
- **现状**：看板目前没有任何平台标识和平台筛选（FilterBar.tsx:85）。
- **Alternatives**: 只加标识、不加筛选。卖家要看某个平台只能逐个勾选店铺，不采用。

## R11. 体检、推送与文案

- **Decision**: 下面这些写死「拼多多」的文案改成按平台或不带平台名，同时升级 `PROMPT_VERSION`：
  - 体检模板（template.ts:30、:37）
  - 大模型系统提示词（prompt.ts:9）
  - 同步过期推送（push/templates:65）
  - web 的若干提示（NoStore、AlertStack、ReportView、DiagnoseEntry、devices、订单追溯）

  体检报告的店铺小节标出平台。代号化规则不变，平台名称可以保留（FR-029）。
- **Rationale**: FR-028 到 FR-030。清单项的判断逻辑本身不依赖平台（盘点确认），不用改。

## R12. 门控与实施顺序

- **Decision**: 分三段：
  1. **平台通用化**：不依赖淘宝实测，也不依赖拼多多 M0（宪章允许 M0 前做框架类工作）；属于 PRD 路线图第三阶段，排期由用户决定。
     - R1、R2、R3、R4 的通用部分、R5 的结构、R6 的查询修复与 `shopType` 覆盖、R7、R8、R9、R10、R11
     - 用测试平台和测试适配器验证
     - 拼多多的行为保持不变，现有测试全部照过
  2. **淘宝版 M0**：3 家以上淘宝、天猫卖家的真实（脱敏）报表，要确认的事项：
     - host 域名、导出方式、能否后台请求
     - 列名、子订单与账单的对应
     - 费率与账单类型、推广工具与 ROI 口径
     - 生意参谋可读的本店页面
     - 阿里妈妈是否独立登录
  3. **淘宝适配器与口径**：淘宝 M0 之后。
     - 插件 `adapters/taobao`
     - 规则 `rules/taobao.ts`
     - 服务端 `adapters/taobao/*` 与报表规格
     - 利润金样本
- **Rationale**: 宪章原则 VI——适配器、列名、口径不能凭猜测实现；通用化不依赖实测，但属于路线图第三阶段，什么时候做由用户决定。
- **风险**：第 1 段会动到 001–008 的核心代码（店铺、入库、利润、插件引擎、看板）。
  - 要求拼多多的现有单元、集成、e2e 测试全部照过。
  - 通用化期间不改拼多多的任何口径。
