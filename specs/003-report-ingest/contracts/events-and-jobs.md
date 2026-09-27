# Contract: 事件与任务

## 事件分发机制（003、004、005 共用）

所有跨功能事件都通过 `server/src/shared/events.ts` 收发，任何功能都不直接往别的功能的队列里塞任务：

- `subscribe(type, queueName, handler)`：接收方在 worker 启动时登记。每个接收方有自己的 BullMQ 队列，比如 005 用 `profit-events`，004 用 `cost-events`。
- `publish(type, payload)`：把事件分别投递到每个已登记接收方的队列（fan-out），各接收方各自重试，互不影响。
- 事件类型和接收方的对照表（`ingest.completed` → 005、004；`cost.changed` / `config.changed` → 005；`rebuild.requested` → 005）写在 `shared/events.ts` 中，并有单元测试校验。
- 保证事件一定发出：003 在批次上记 `eventEmittedAt`，004 用共享的 OutboxEvent 表。两者最终都调用 `publish`。

## 对外发出的事件（005、004 订阅）

### `ingest.completed`
与 005 `contracts/jobs.md` 的入站事件定义一致：

```ts
{ tenantId: string; storeId: string; kind: 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';
  dateFrom: string; dateTo: string;   // 本次实际发生变化的 bizDate 范围；空报表或没有变化时取 coverage 范围
  ingestId: string }                  // = batchId
```

- 只在批次状态为 SUCCEEDED 或 PARTIAL 时发出，每个批次一条（FR-018）。
- 发出时机：入库事务提交之后。如果进程在提交后、发出前崩溃，启动时会补发（outbox：`IngestBatch.eventEmittedAt` 为空且状态为成功的批次重新发出）。
- 由 `triggeredBy = REPARSE` 产生的批次不发这个事件。

### `rebuild.requested`
按 005 的定义：`{tenantId, storeId, dateFrom, dateTo, reason: "reparse:<kind>:<ruleVersion>"}`。
一次重新解析任务完成后发出一条（research R9）。

## 内部任务（BullMQ 队列 `ingest`）

> jobId 列中的冒号只是示意各部分。BullMQ 不允许自定义任务 ID 含冒号，实现时统一用 `server/src/shared/job-id.ts` 的 `jobId()` 以 `|` 拼接（如 `process|{batchId}`）；事件投递到接收方队列时的 jobId 同样如此（`{事件类型}|{去重键}`）。

| 任务 | payload | jobId | 说明 |
|---|---|---|---|
| `ingest.process` | `{tenantId, storeId, batchId}` | `process:{batchId}` | 定位表头 → 个人信息检查 → 店铺一致性检查 → 保存原始文件 → 缺列判断 → 解析 → 原子入库 → 更新 SyncStatus → 发出事件 → 删除 incoming 文件 |
| `ingest.reparse` | `{tenantId, storeId, kind, from, to, reason}` | `reparse:{storeId}:{kind}` | 按 R9 执行 |
| `ingest.purge` | `{}` | `purge:{yyyy-mm-dd}` | 每天运行；删除超过 13 个月的原始文件（R10） |
| `ingest.sweep-incoming` | `{}` | `sweep:{yyyy-mm-dd-hh}` | 每小时运行；删除超过 24 小时的 incoming 残留文件（R2） |

- worker 执行前按 005 T020 的 guard 校验 storeId 属于 tenantId。
- 同一店铺的 `ingest.process` 可以并发执行：R6 的「较新者为准」保证结果与执行顺序无关。
  重新解析期间持有 `lock:ingest:{storeId}:{kind}` 并设置标记 `reparsing:{storeId}:{kind}`；`ingest.process` 看到这个标记时延迟 30–60 秒重试，不抢锁（research R9）。
- 失败策略：数据类问题（个人信息、店铺不一致、格式不符、无法读取）进入终态，不重试；系统错误指数退避重试 3 次，全部失败后记为 FAILED 并告警。
- 结构化日志：`{job, tenantId, storeId, batchId, kind, rowCount, errorCount, status, durationMs}`，不记录任何单元格内容。
