# Contract: 事件与任务（BullMQ 队列 `profit`）

所有 payload 使用 zod 定义。`tenantId` 只能由服务端在入队时写入：来源是会话或 ingest 记录，
不接受来自插件或客户端的值（宪章原则 II）。worker 执行前 MUST 校验 `storeId` 属于 `tenantId`，不属于就直接失败，不重试。

## 入站事件（由其他功能发出）

事件通过 `shared/events.ts` 分发（见 003 contracts/events-and-jobs.md「事件分发机制」）；005 在自己的队列 `profit-events` 上接收。

| 事件 | 发出方 | payload | 005 的响应 |
|---|---|---|---|
| `ingest.completed` | 003 | `{tenantId, storeId, kind: 'ORDER'\|'BILL'\|'PROMO'\|'PRODUCT', dateFrom, dateTo, ingestId}` | ORDER → `recalc-orders`（包括收货、退款状态变化 → `apply-refunds`）；BILL → `reconcile`；PROMO → `allocate-promo`；最后都会触发 `aggregate-daily` 和 `breakeven` |
| `cost.changed` | 004 | `{tenantId, storeId?, keys: {keyType: 'MERCHANT_CODE'\|'SKU_ID'\|'PRODUCT_ID', keyValue, storeId?}[], effectiveFrom}`（004 contracts/events.md） | 对受影响的订单 `recalc-orders`（FR-020）；storeId 为空的键影响该租户下的所有店铺 |
| `config.changed` | FEE_RULE：005 配置 API；SELLER_FEE：004 | `{tenantId, storeId, what: 'FEE_RULE'\|'SELLER_FEE', productId?, effectiveFrom, fields?: ('waybill'\|'packaging'\|'returnRecovery')[]}` | 同上；`fields` 只含 `returnRecovery` 时，只重算退货退款订单 |
| `rebuild.requested` | 005 API、003 重新解析 | `{tenantId, storeId, dateFrom, dateTo, reason}` | 卖家发起：入队前校验配额，然后执行 `full-rebuild`。`reason` 以 `reparse:` 开头时属于运营方修正口径的操作，不校验配额，只写审计日志（003 research R9） |

## 任务

> jobId 列中的冒号只是示意各部分。BullMQ 不允许自定义任务 ID 含冒号，实现时统一用 `server/src/shared/job-id.ts` 的 `jobId()` 以 `|` 拼接（如 `recalc|{storeId}|{dateFrom}|{dateTo}`）。

| 任务 | payload | jobId（去重键） | 说明 |
|---|---|---|---|
| `recalc-orders` | `{tenantId, storeId, dateFrom, dateTo, orderIds?}` | `recalc:{storeId}:{dateFrom}:{dateTo}` | 重算预估；已是 ACTUAL 的订单只重算卖家侧成本 |
| `allocate-promo` | `{tenantId, storeId, dates[]}` | `promo:{storeId}:{date}` | 按商品和日期分摊，写 PROMO 项和 UnallocatedPromo |
| `reconcile` | `{tenantId, storeId, dateFrom, dateTo}` | `recon:{storeId}:{dateFrom}:{dateTo}` | 对账，写 UnmatchedBillFlow |
| `apply-refunds` | `{tenantId, storeId, orderIds[]}` | `refund:{storeId}:{hash(orderIds)}` | 退款冲回 |
| `aggregate-daily` | `{tenantId, storeId, dates[], dateBasis[]}` | `agg:{storeId}:{date}` | 写 ProfitDaily |
| `breakeven` | `{tenantId, storeId, asOfDate, windows: [1,7,14,30]}` | `be:{storeId}:{asOfDate}` | 写 ProductBreakeven 和 PlanProfitability |
| `full-rebuild` | `{tenantId, storeId, dateFrom, dateTo, runId}` | `rebuild:{storeId}` | 写入新 run 后原子切换（R6） |

## 执行规则

- 同一店铺的写任务通过 Redis 锁 `lock:profit:{storeId}` 串行；拿不到锁时延迟 5–30 秒重试（R7）。
- 链式触发的顺序：`recalc-orders` → `allocate-promo` → `apply-refunds` → `reconcile` → `aggregate-daily` → `breakeven`。
  由前一个任务完成时入队下一个；jobId 去重保证不会重复执行。
- 每个任务只负责找出受影响的订单（以及计算推广分摊份额），订单利润一律通过 `computeOrder` 从输入整体重新推导（research R15），
  所以任务执行顺序不影响最终结果。
- `full-rebuild` 在执行期间独占该店铺，排在它后面的增量任务等它完成后，在新 run 上执行。
- 失败处理：`ProfitInputError` 属于数据问题，不重试，直接告警；其他错误按指数退避重试 3 次。
- 可观测：每个任务记录 `{jobName, tenantId, storeId, durationMs, ordersTouched, outcome}` 的结构化日志。

## 实现说明（2026-09-27）

- **jobId**：在上表的去重键后再拼上触发它的事件 ID。同一事件重复投递时仍然去重；不同事件各自执行——按表中的键原样去重，会在任务执行期间吞掉新的变更（BullMQ 对执行中和已完成保留的任务同样按 ID 去重）。重算是幂等的，多执行一次只多花时间。
- **链式触发的简化**：`recalc-orders`、`allocate-promo`、`apply-refunds`、`reconcile` 都以「天」为单位整体重算受影响日期的订单，并在同一个任务（同一把店铺锁）内接着执行 `aggregate-daily` 和 `breakeven`，不再逐个入队。因为订单利润由 computeOrder 从输入整体推导，结果与原先的链式顺序一致。`aggregate-daily`、`breakeven` 仍可单独入队；`breakeven` 另由每天 00:30 的定时任务为所有店铺执行。
- **full-rebuild**：重算该店铺全部日期，请求中的日期范围只记录在 run 上。

