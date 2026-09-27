# CLAUDE.md — pdd-profit（多平台电商利润工作台，开发代号）

> Claude Code 在本项目的执行规则。开始任务前先读本文件和 `docs/PRD.md`。
> 当前阶段：**M0 验证与并行开发**。M0 判断点通过前，只实现不依赖实测结论的部分（宪章 2.0.0 原则 VI）：
> 002 插件的平台适配器、003 的 ReportSpec 列名、口径校准值等到 M0 之后；实现顺序：框架 → 005 核心 → 003 管道 → 004 → 001 → 006 → 007。

## 项目一句话
面向国内中小卖家（1–20 店）的利润与推广分析 SaaS。首发拼多多：装一个浏览器插件，
看清每个店、每个商品、每个推广计划是否真的赚钱。主打功能：**盈亏平衡 ROI**。

## 已确认决策（勿擅自更改，改动需用户确认并同步 docs/PRD.md）
- 平台顺序：拼多多 → 淘宝/天猫 → 抖店；跨境暂不排期（数据模型预留多币种、多站点）
- 数据来源：浏览器插件在卖家登录态后台采集；**官方报表下载为主、后台内部接口为辅**，读 DOM 仅作最后手段；跑通后再接官方 API
- 数据边界：**只读卖家自己店铺的数据**；不碰生意参谋市场洞察、多多情报等平台市场/行业数据；不汇总分发多用户数据
- 买家个人信息：插件在本地剥离姓名、电话、详细地址后才上传，服务端永不接收
- 只读不写：插件和 AI 都不在平台后台执行任何写操作（改价、调出价、暂停推广等）
- 利润口径：订单预估利润（实时）→ 结算后按账单对账改为实际值 → 退款冲回
- 成本表：Excel 模板导入 + 在线修改；按 商家编码 > SKU ID > 商品 ID 的顺序匹配（商品级成本为兜底，所有 SKU 共用）；每条成本带生效日期
- 不做 ERP（进销存、打单发货）
- 部署：香港 VPS；AI 模型可插拔，默认 DeepSeek / 通义千问（OpenAI、Gemini 不对香港开放）
- 推送：企业微信群机器人 Webhook
- 收费：按店铺数分档 + 免费版（1 店、7 天数据）；内测免费

## 仓库
- GitHub 私有仓库：https://github.com/kevinlee-1987/ecom-profit-workbench（默认分支 main）
- 开发代号仍为 pdd-profit；正式产品名 M2 内测前确定

## 项目性质
全新独立项目，与 E:\agent 下其他项目（ListFlow / ec-toolkit 等）**没有代码关联**，不复用、不引用它们的代码。

## 技术栈（M1 开工时再细化）
- Next.js + TypeScript + Tailwind
- Prisma + PostgreSQL（多租户、多店铺、按日时间序列）
- BullMQ + Redis（报表解析、利润计算、AI 体检一律走队列）
- 登录：自建手机验证码 + 微信扫码；多租户自建（租户 + 成员 + 角色）
- 原始报表存腾讯云 COS 香港（ap-hongkong），代码只走 S3 兼容接口，可切换 R2；保存 13 个月；路径前缀 `tenants/{tenantId}/stores/{storeId}/raw/`，口径修正后可重算
- 浏览器扩展：Manifest V3，按平台分适配器，只申请必要的 host_permissions
- 部署：香港 VPS，Docker + PM2

## 多租户铁律
1. 所有业务表都有 `tenantId`；任何查询必须带 `tenantId` 过滤，tenantId 只来自服务端会话
2. 对象存储路径按租户隔离，禁止跨租户读写
3. 消耗资源的动作（同步、AI 体检）先校验配额

## 代码规范
- 严格 TypeScript，杜绝 `any`；解析平台报表时先校验字段，缺字段抛可读错误（报表改版要能被发现）
- **钱一律用 Decimal**，不用 float；ROI、利润率计算保留精度到展示层再四舍五入
- 新增平台 = 新增适配器 + 注册，不在业务逻辑里写平台 if-else
- 改 schema 一律 `prisma migrate dev`，不用 `db push`

## 开发流程（Spec Kit）
- 项目宪章：`.specify/memory/constitution.md`（原则 I–VI，plan 阶段逐条核对）
- 每个功能：`/speckit-specify` → `/speckit-clarify` → `/speckit-plan` → `/speckit-tasks` → `/speckit-analyze` → `/speckit-implement`
- 产物放 `specs/NNN-功能名/`（spec.md、plan.md、tasks.md 等）
- M0 判断点通过前，只对不依赖 M0 实测结论的任务执行 implement（范围见各功能 tasks.md 顶部的「执行门控」）；口径类占位值必须标注【M0 校准】

## 目录
- `docs/PRD.md`：需求文档（线上版：https://claude.ai/artifact/73UrWVQZYQiUhY9pP5sELz，修改本地版时要同步线上版）
- `m0-validation/`：M0 利润模板与卖家报表样本（样本须脱敏，不进 git）
- `extension/`：浏览器插件（M1）
- `server/`：后端与 worker（M1）
- `web/`：看板前端（M2）
