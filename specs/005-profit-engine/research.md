# Research: 利润引擎

**Feature**: 005-profit-engine | **Date**: 2026-09-23

Technical Context 中没有遗留的 NEEDS CLARIFICATION。以下是方案中需要事先定下的决定。
标注「M0 校准」的项，默认值要在 M0 拿到真实账单后确认，但结构上不需要等。

---

## R1. 仓库结构：server 包 + web 应用

- **Decision**: 使用 pnpm workspace。`server/` 放 Prisma schema、领域模块和 BullMQ worker；
  `web/` 是 Next.js 应用，Route Handler 作为 HTTP 层，直接引用 `server` 包的领域服务。
  web 的 API 骨架由 003 在 M1 先建立（003 research R13），005 的读接口和 006 的页面之后加在这个骨架上。
  005 只写 `server/` 里的代码，外加 HTTP 契约（contracts/profit-api.md），由 web 实现。
- **Rationale**: 利润计算必须在 worker 里跑（宪章：计算走队列），和 Next.js 进程分开部署。
  共用一个 TS 包可以避免维护两套类型；不需要额外的 API 服务。
- **Alternatives**: 单体 Next.js 同时起 worker（部署耦合、worker 被 Next 构建流程绑住）；
  单独的 Fastify API（多一个服务，MVP 不值得）。
- **Note**: 这是跨功能决定。001（租户与登录）的 plan 必须沿用；有冲突时回到这里修订。

## R2. 纯函数计算核心 + 外层编排

- **Decision**: `server/src/profit/core/` 只放纯函数：输入已校验的订单、成本、费率、推广、账单数据，
  输出利润结果。不访问数据库、队列和时钟。数据库读写和任务调度放在 `profit/jobs/`、`profit/repo/`。
- **Rationale**: 宪章原则 III 要求用 M0 真实账单做单元测试。纯函数可以直接吃 fixture，
  不起数据库就能跑；重算、增量计算、全量重建也都复用同一套函数，口径不会分叉。
- **Alternatives**: 在 SQL 里做计算（性能好，但口径难测、难追溯来源）；在 service 类里混写 IO（难测）。

## R3. 精确十进制

- **Decision**: 计算使用 `decimal.js`（与 Prisma `Decimal` 同源）。数据库中金额列为 `Decimal(18,4)`，
  比率和 ROI 列为 `Decimal(12,8)`。只在展示层按 FR-023 四舍五入（ROUND_HALF_UP）。
  推广费分摊用**最大余数法**分到 0.0001 元，保证各订单分摊之和严格等于花费。
- **Rationale**: 宪章原则 III 禁止 float。分摊和退款率估算会产生不足一分的零头，
  存 4 位小数就不必在中间环节四舍五入；最大余数法保证合计不漂移。
- **Alternatives**: 以「分」为单位存整数（分摊零头无法表示）；只存 2 位小数（中间环节就要四舍五入，违反宪章）。

## R4. 输入契约先行（003/004 尚未实现）

- **Decision**: 005 在 data-model.md 的「输入实体」一节中写明需要的字段，由 003（报表解析）和 004（成本表）实现。
  005 核心先用 fixture 开发和测试；接数据库部分等 003/004 的表落地后再做。
- **Rationale**: 利润口径是最高风险项，应该最先定下来。输入字段反过来约束解析器必须校验这些字段（宪章原则 IV）。
- **Alternatives**: 等 003/004 做完再做 005（口径最晚验证，风险后置）。

## R5. 订单利润记录：头 + 费用明细 + 事件流

- **Decision**:
  - `OrderProfit` 每订单一行，存汇总金额、状态和归属日期。
  - `OrderProfitComponent` 每费用项一行，存金额、口径（预估/实际）、来源和参数快照（FR-008）。
  - `OrderProfitEvent` 只追加，记录每次状态变化和重算前后的值（FR-018）。
- **Rationale**: 满足逐项追溯和预估—实际差异报告（FR-019）；历史值留在事件流里，不需要给每张表做版本化。
- **Alternatives**: 宽表每项一列（新增费用类型要改 schema，违背宪章原则 V 的可扩展费用类型）；
  完整复式记账（MVP 过重）。

## R6. 全量重建的原子切换

- **Decision**: 每次全量重建创建一个 `ProfitRun`，新结果写到这个 runId 下。
  写完后在一个事务里把 `StoreProfitState.activeRunId` 指到新 run，旧 run 异步清理。
  读取一律按 `activeRunId` 过滤。增量重算（FR-020）直接在当前 active run 上按批次、分事务更新。
- **Rationale**: 满足 FR-021「重算期间显示旧结果、完成后一次切换」。只多一列指针，不需要影子表。
- **Alternatives**: 影子表 + 表名交换（Prisma 不友好）；全量锁表重算（重算期间看板空白）。

## R7. 队列与任务编排

- **Decision**: 使用 BullMQ 单队列 `profit`，任务类型：
  - `recalc-orders`：按订单集合或日期范围重算预估
  - `allocate-promo`：按店铺和日期分摊推广费
  - `reconcile`：按店铺和账单批次对账
  - `apply-refunds`：处理退款冲回
  - `aggregate-daily`：按店铺和日期重算日汇总
  - `breakeven`：按店铺和统计窗口计算保本 ROI 与计划盈亏
  - `full-rebuild`：全量重建

  每个任务的 jobId 用「类型 + 店铺 + 日期范围」生成，重复触发会自动合并。
  同一店铺的写任务用 Redis 锁（`SET NX PX`）串行；拿不到锁的任务延迟重试。
  触发来源是 003 发出的 `ingest.completed` 事件和 004、配置变更发出的 `cost.changed` / `config.changed` 事件。
- **Rationale**: SC-003 要求 5 分钟内更新，队列加去重就够了。按店铺串行可以避免推广分摊和重算并发时交叉写入。
  BullMQ 开源版没有分组并发，用锁实现最简单。
- **Alternatives**: 每种任务一个队列（运维更复杂）；BullMQ Pro 分组（收费）。
- **Note**: 各任务只负责找出「哪些订单要重算」，具体计算一律走 R15 的 `computeOrder`。

## R8. 保本 ROI 的加权计算

- **Decision**: 商品在统计窗口内的推广前利润率 =
  Σ(订单推广前利润) ÷ Σ(订单成交收入)，只统计有成本的订单。这个比值天然就是按 SKU 成交额加权（FR-009）。

  计划级保本 ROI（FR-013）= Σ推广成交额ᵢ ÷ Σ(推广成交额ᵢ × 利润率ᵢ)，也就是按推广成交额加权后利润率的倒数。
  - 估算亏损 = 花费 − Σ(推广成交额ᵢ × 利润率ᵢ)
  - 建议最低目标 ROI = 计划保本 ROI，向上取 2 位小数
  - 「接近保本」的判定：|实际 ROI − 保本 ROI| ≤ 10% × 保本 ROI
  - Σ(推广成交额ᵢ × 利润率ᵢ) ≤ 0 时，计划没有保本 ROI，因为推得越多亏得越多：判为 LOSS，并标记 lossWithoutPromo，
    不给建议目标 ROI，估算亏损照常计算（2026-09-23 制作 M0 模板时补充）

  窗口内商品没有有成本的订单时，窗口自动扩到 30 天；仍然没有就标记「数据不足」。
- **Rationale**: 盈亏平衡条件是 花费 = Σ推广成交额 × 利润率，所以只能用这种加权方式。
  对各商品的保本 ROI 直接取算术平均在数学上是错的。
- **Alternatives**: 按商品保本 ROI 算术平均（错误）；只取主推商品（全站推广下失真）。

## R9. 平台费率与账单映射（M0 校准）

- **Decision**: 拼多多适配器在代码中提供带生效日期的默认费率规则；租户的覆盖值存在 `FeeRule` 表（有 tenantId），
  可以按店铺或类目覆盖。适配器同时提供默认规则和 `BillTypeMapping`（原始账单类型 → 费用类型）。默认值：
  - 技术服务费：成交额 × 0.6%
  - 类目扣点：0，可配置
  - 运费险：按单固定金额，可配置

  这些数值都标记为「M0 校准」。业务核心只认 `FeeKind` 枚举，不认平台原始字段（宪章原则 V）。
- **Rationale**: 真实口径只能从账单确认。默认值集中在适配器的一个文件里，校准时只改这个文件和 fixture，不动业务核心。
  默认值不入库，所有入库的表都保留 tenantId，不需要为宪章原则 II 开例外。
- **Alternatives**: 默认值存进无 tenantId 的公共表（违反宪章原则 II）；建租户时复制一份默认值（校准后要回填所有租户）；在核心代码里写死常量（违反宪章原则 V）。

## R10. 退款类型识别（M0 校准）

- **Decision**: 003 输出统一的 `RefundType` 枚举：`BEFORE_SHIP`、`REFUND_ONLY`、`RETURN_REFUND`、`PARTIAL`。
  原始状态到枚举的映射放在拼多多适配器里，M0 用样本确认。无法识别的退款按 `REFUND_ONLY` 处理（口径最保守，利润不会被高估），
  同时打标记并告警。
- **Rationale**: 宁可少算利润，也不能多算；未识别状态告警也符合宪章原则 IV「改版要能被发现」。

## R11. 实际利润的「与账单一致」口径

- **Decision**: SC-002 的一致性校验对象是「平台结算净额」，即订单所有账单流水金额之和，
  必须与平台账单逐单相等（精确到分）。实际利润 = 平台结算净额 − 卖家侧成本（商品成本、面单、包材赠品、分摊推广费、冲回损失）。
- **Rationale**: 卖家侧成本不在平台账单里，只有平台结算这一部分能和账单严格比对。

## R12. 租户隔离的实现

- **Decision**: 采用两层防护。
  1. 所有 repo 函数的第一个参数是 `TenantScope { tenantId }`。
  2. Prisma Client Extension 拦截带 `tenantId` 字段模型上的查询，where 条件里缺 `tenantId` 就直接抛错。

  任务 payload 里的 `tenantId` 由服务端在入队时写入（来自会话或 ingest 记录）。worker 执行前再校验 `storeId` 属于该租户。
  配额校验放在入队前的服务层（`full-rebuild` 计入配额；增量任务不计）。
  001 实现前 `QuotaChecker` 用放行的替身，生产环境启动时检测到替身 MUST 直接拒绝启动。
- **Rationale**: 满足宪章原则 II 和 FR-024；Extension 可以兜住 repo 层遗漏的过滤条件。
  增量重算不单独计配额，因为它们只由同步（`ingest.completed`）或卖家修改成本与配置触发：
  同步已经按宪章计过配额，成本与配置修改的频率受人工操作限制。只有卖家主动发起的全量重建才是独立的耗资源动作。

## R13. 测试策略

- **Decision**: 使用 Vitest。
  - **核心单元测试**：随仓库提交的合成 fixture，覆盖 spec 里全部验收场景。
  - **金样本测试**：读取 `m0-validation/samples/` 下的脱敏数据和卖家确认的期望值（该目录不进 git）；
    目录不存在时自动跳过，CI 打印跳过原因。
  - **集成测试**：用 docker compose 起 Postgres 和 Redis，跑任务端到端流程和跨租户越权的负向用例。
- **Rationale**: 宪章原则 II（越权负向测试）、III（真实账单校准）。样本不进 git 是 CLAUDE.md 的规定。

## R14. 版本与依赖

- **Decision**: Node.js 22 LTS，TypeScript 严格模式（`strict`、`noUncheckedIndexedAccess`），
  Prisma、BullMQ、decimal.js、zod、Vitest 在 M1 开工时锁定当时最新的稳定版（用 Context7 核对）。
- **Rationale**: 现在锁版本，到 M1 开工时可能已经过时。
- **锁定结果（2026-09-27 开工时）**: Node.js 24 LTS；TypeScript 6.0.3（typescript-eslint 8.70 只支持 TypeScript < 6.1，暂不用 7.x）；
  Prisma / @prisma/client 7.10.0（npm 的 latest 标签指向 8.0.0-rc，属于预发布版，不用）；BullMQ 6.3.9 + ioredis 6.0.0；
  decimal.js 10.6.0；zod 4.6.5；Vitest 5.0.2；ESLint 10.11.0。

## R15. 订单利润按输入整体推导（确定性重算）

- **Decision**: 核心提供 `computeOrder(inputs)`，每次都从输入出发，依次执行 预估 → 加推广分摊 → 退款冲回 → 账单对账，
  得到这笔订单的完整结果（状态、金额、费用项）。输入包括订单、成本、费率、卖家配置、退款率、推广分摊份额和账单流水。
  所有任务（增量重算、推广分摊、对账、退款、全量重建）都调用它，不在当前状态上打补丁。
  新旧结果不同时由 repo 写事件（FR-018）。
- **Rationale**: 按状态修补时，重算预估会覆盖掉已有的冲回和对账结果，而且结果依赖任务执行顺序。
  整体推导保证同样的输入永远得到同样的结果（contracts/core.md 不变量 6），全量重建和增量重算的口径也完全一致。
  退款撤销、账单早到、报表重复同步这些情况都能自然处理。
- **Alternatives**: 按状态分支、增量修补（容易出错，结果依赖执行顺序）；事件溯源重放（MVP 过重）。
