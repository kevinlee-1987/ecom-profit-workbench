# pdd-profit Constitution

## Core Principles

### I. 只读自有数据，买家隐私本地剥离（NON-NEGOTIABLE）

- 插件与服务端只采集卖家**自己店铺**的订单、账单、推广、商品数据。
- MUST NOT 采集生意参谋市场洞察、多多情报等平台市场/行业数据；MUST NOT 汇总多个用户的数据再分发。
- 买家姓名、电话、详细地址 MUST 在插件本地剥离后才上传；服务端 API MUST 拒收含这些字段的载荷。
  上传只保留订单号、SKU、金额、状态、省份。
- 插件和 AI MUST NOT 在平台后台执行任何写操作（改价、调出价、暂停推广等）；广告相关功能只给建议。
- 采集优先级：官方报表下载 > 后台内部接口 > 读 DOM（最后手段）。host_permissions 只申请必要域名。

理由：这是产品卖点（"不碰你的买家数据"），也是法律风险底线（淘宝诉美景案）。

### II. 多租户隔离（NON-NEGOTIABLE）

- 所有业务表 MUST 有 `tenantId`；任何查询 MUST 带 `tenantId` 过滤，`tenantId` 只来自服务端会话，
  MUST NOT 取自请求参数或插件上报内容。
- 对象存储路径 MUST 使用前缀 `tenants/{tenantId}/stores/{storeId}/raw/`，禁止跨租户读写。
- 消耗资源的动作（同步、AI 体检、重算）MUST 先校验配额。配额针对租户发起的动作；运营方为修正口径发起的
  操作（如重新解析、由此触发的重建）不计配额，但 MUST 写审计日志。
- 涉及数据访问的功能 MUST 有跨租户越权的负向测试。

### III. 钱的精度与口径可追溯

- 金额、费率、ROI、利润率 MUST 用 Decimal 计算，禁止 float；只在展示层四舍五入。
- 利润分预估 / 实际两个口径：下单预估 → 账单对账改为实际 → 退款冲回；两者 MUST 分开存储和展示。
- 成本按 商家编码 > SKU ID > 商品 ID 的顺序匹配，每条成本带生效日期；历史订单 MUST 按当时生效成本计算。
- 原始报表 MUST 原样保存，解析规则或口径修正后 MUST 能从原始文件重算。
- 利润引擎与保本 ROI 计算 MUST 有单元测试，用例以 M0 真实（脱敏）账单校准的结果作为期望值。

理由：利润算错 = 卖家失去信任，是产品最大风险之一。

### IV. 报表解析防改版

- 严格 TypeScript，禁止 `any`。
- 解析平台报表 MUST 先按 schema 校验字段；缺字段或类型不符时抛出可读错误（指明报表类型、字段名），
  MUST NOT 静默填默认值。
- 采集或解析失败 MUST 可观测（记录 + 告警），让报表改版能被第一时间发现。

### V. 平台适配器可扩展

- 新增平台 = 新增适配器 + 注册；业务逻辑中 MUST NOT 出现按平台的 if-else。
- 数据模型预留多币种、多站点、可扩展费用类型，但 MVP 不为跨境写实现代码。

### VI. 阶段门控与范围克制

- M0 判断点（≥3 位卖家交出真实报表且 Excel 模板利润被认可）通过前，MUST NOT 实现依赖 M0 实测结论的部分：
  - 002 插件的平台适配器（采集方式取决于 M0 清单 D5「后台能否静默导出」）
  - 003 中依赖真实报表的列名与字段映射（ReportSpec）
  - 任何把猜测值当作校准结果的口径（默认费率、账单类型映射、退款类型映射等）

  这些部分在 M0 前只能用替身或 fixture；口径类默认值可以先放占位值，但 MUST 标注【M0 校准】，
  并且 MUST NOT 在面向卖家的界面或文档中表述为已校准。
- M0 判断点通过前，允许实现不依赖实测结论的部分：项目框架（monorepo、数据库、队列、web 骨架）、
  001 租户与登录、003 的入库管道与结构化表（不含 ReportSpec 列名）、004 成本表、005 利润引擎的核心纯函数与编排、
  006 看板与 007 体检推送的服务层、接口和简单可用的页面（界面细节后续迭代）。
  实现顺序：框架 → 005 核心 → 003 管道 → 004 → 001 → 006 → 007。
- 规格、方案与 M0 验证材料（含用示例数据的原型）任何时候都可以编写。
- 明确不做：ERP（进销存、打单发货）、平台写操作、市场数据产品。超出 PRD 当前阶段的需求进入路线图，不进当前 spec。
- 优先最简单可行方案（YAGNI）；引入新基础设施或抽象层 MUST 在 plan 的 Complexity Tracking 中说明理由。

## 技术与合规约束

- 栈：Next.js + TypeScript + Tailwind；Prisma + PostgreSQL；BullMQ + Redis；浏览器扩展 Manifest V3。
- 报表解析、利润计算、AI 体检 MUST 走队列，不在请求线程同步执行。
- Schema 变更 MUST 使用 `prisma migrate dev`，禁止 `db push`。
- 部署香港 VPS（Docker + PM2）；AI 模型可插拔，默认 DeepSeek / 通义千问。
- 登录与多租户自建（手机验证码 + 微信扫码；租户 + 成员 + 角色）。
- 推送使用企业微信群机器人 Webhook。
- 本项目与 E:\agent 下其他项目无代码关联，MUST NOT 复用或引用其代码。
- 卖家报表样本 MUST 脱敏且不进 git。

## 开发流程与质量门

- 每个功能按 Spec Kit 流程推进：`/speckit-specify` → `/speckit-clarify` → `/speckit-plan`
  → `/speckit-tasks` → `/speckit-analyze` → `/speckit-implement`；spec 与 plan 各设一次人工审核关卡。
- plan 的 Constitution Check MUST 逐条核对原则 I–VI，违反项必须写明理由或调整方案。
- 实现完成后运行 `/code-review`；涉及上传、鉴权、租户数据的改动加跑 `/security-review`。
- 与已确认决策冲突的改动，MUST 先经用户确认并同步更新 `docs/PRD.md` 与 `CLAUDE.md`。

## Governance

- 本宪章高于其他开发惯例；`CLAUDE.md` 为运行时开发指引，二者冲突时以本宪章为准并同步修正 CLAUDE.md。
- 修订须用户确认，并在文件顶部写 Sync Impact Report。
- 版本号语义化：删除或重定义原则为 MAJOR，新增原则或实质扩展为 MINOR，措辞澄清为 PATCH。
- 每次 `/speckit-plan` 与 `/speckit-analyze` 都视为一次合规审查。

**Version**: 2.0.0 | **Ratified**: 2026-09-23 | **Last Amended**: 2026-09-27
