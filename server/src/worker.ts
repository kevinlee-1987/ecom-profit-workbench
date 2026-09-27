import { pathToFileURL } from 'node:url';
import { DelayedError, Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { IngestDeps } from './ingest/deps.js';
import { createIngestDeps } from './ingest/factory.js';
import { markFailed, processBatch, RetryLaterError } from './ingest/jobs/process.js';
import { INGEST_JOB_OPTIONS, INGEST_QUEUE, processPayload, reparsePayload } from './ingest/jobs/queue.js';
import { purgeExpiredRaw } from './ingest/jobs/purge.js';
import { INGEST_EVENTS_QUEUE, subscribeIngestEvents } from './ingest/jobs/purge-handler.js';
import { EventBus } from './shared/events.js';
import { createCostDeps } from './costs/factory.js';
import { createProfitDeps, profitMissingCostProvider } from './profit/factory.js';
import { subscribeProfitEvents } from './profit/jobs/events.js';
import { subscribeProfitPurge } from './profit/jobs/purge-handler.js';
import { PROFIT_QUEUE } from './profit/jobs/queue.js';
import { registerProfitSchedulers, startProfitWorker } from './profit/worker.js';
import { COSTS_QUEUE } from './costs/jobs/queue.js';
import { subscribeCostPurge } from './costs/jobs/purge-handler.js';
import { startCostWorker, subscribeCostEvents } from './costs/worker.js';
import { flushAlertWindows } from './shared/alert.js';
import { startOutboxLoop } from './shared/outbox.js';
import { ensurePlans } from './tenancy/plans.js';
import { DbPurgeAcker, requestDuePurges } from './tenancy/purge.js';
import { requestDueTenantPurges } from './tenancy/tenant-delete.js';
import { reparse } from './ingest/jobs/reparse.js';
import { replayUnemitted } from './ingest/jobs/outbox.js';
import { sweepIncoming } from './ingest/jobs/sweep-incoming.js';
import { safeLog } from './ingest/core/safe-log.js';
import { assertNoStubsInProduction } from './shared/stubs.js';
import { createDiagnosisDeps, startDiagnosisWorker } from './diagnosis/factory.js';
import { createPushDeps, startPushSendWorker } from './push/factory.js';
import { pushReport } from './push/services/report-push.js';
import { subscribePushEvents } from './push/jobs/events.js';
import { registerOpsSink } from './push/ops-sink.js';
import { loadDiagnosisPushConfig } from './shared/config/diagnosis-push.js';
import { registerPushSchedulers, startPushCronWorker } from './push/worker.js';
import { subscribeDiagnosisPurge } from './diagnosis/jobs/purge-handler.js';

/**
 * worker 进程入口（005 T021、003 T026）。与 web 分进程部署，但必须同机（共享 incoming 目录）。
 * 启动顺序：替身检查 → 组装依赖 → 补发未发出的事件 → 注册定时任务 → 开始消费队列。
 */
export async function ingestProcessor(deps: IngestDeps, job: Job, token?: string): Promise<unknown> {
  switch (job.name) {
    case 'ingest.process':
      return delayOnRetryLater(job, token, () => processBatch(deps, processPayload.parse(job.data)));
    case 'ingest.reparse':
      return delayOnRetryLater(job, token, () => reparse(deps, reparsePayload.parse(job.data)));
    case 'ingest.sweep-incoming':
      return sweepIncoming(deps.incoming);
    case 'ingest.purge':
      return purgeExpiredRaw(deps);
    case 'alert.flush-windows':
      return flushAlertWindows(deps.redis);
    case 'tenant.purge-due':
      return (await requestDuePurges(deps.db, deps.redis)) + (await requestDueTenantPurges(deps.db));
    default:
      throw new UnrecoverableError(`未知的入库任务：${job.name}`);
  }
}

/** RetryLaterError：把任务推迟到指定时间后再执行，不计入重试次数 */
async function delayOnRetryLater<T>(job: Job, token: string | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof RetryLaterError) {
      await job.moveToDelayed(Date.now() + e.delayMs, token);
      throw new DelayedError();
    }
    throw e;
  }
}

export function startIngestWorker(deps: IngestDeps, concurrency = 4): Worker {
  const worker = new Worker(INGEST_QUEUE, (job, token) => ingestProcessor(deps, job, token), {
    connection: deps.redis,
    concurrency,
  });
  worker.on('failed', (job, err) => {
    if (!job || job.name !== 'ingest.process') return;
    const exhausted = job.attemptsMade >= (job.opts.attempts ?? INGEST_JOB_OPTIONS.attempts);
    if (!exhausted || err instanceof UnrecoverableError) return;
    const parsed = processPayload.safeParse(job.data);
    if (parsed.success) {
      markFailed(deps, parsed.data, err).catch((e: Error) => safeLog('error', 'ingest.markFailed', {}, e));
    }
  });
  return worker;
}

async function main(): Promise<void> {
  assertNoStubsInProduction();
  const deps = createIngestDeps();
  const profitDeps = createProfitDeps(deps);
  const costDeps = createCostDeps(deps, process.env, { missing: profitMissingCostProvider(profitDeps) });
  const acker = new DbPurgeAcker(deps.db);
  await ensurePlans(deps.db);
  assertNoStubsInProduction(); // 组装依赖时替身才会登记，再检查一次
  await replayUnemitted(deps);
  const scheduler = new Queue(INGEST_QUEUE, { connection: deps.redis });
  await scheduler.upsertJobScheduler('ingest-sweep-incoming', { pattern: '0 * * * *' }, { name: 'ingest.sweep-incoming' });
  await scheduler.upsertJobScheduler('ingest-purge', { pattern: '30 3 * * *', tz: 'Asia/Shanghai' }, { name: 'ingest.purge' });
  await scheduler.upsertJobScheduler('alert-flush-windows', { pattern: '*/5 * * * *' }, { name: 'alert.flush-windows' });
  await scheduler.upsertJobScheduler('tenant-purge-due', { pattern: '0 4 * * *', tz: 'Asia/Shanghai' }, { name: 'tenant.purge-due' });
  const costScheduler = new Queue(COSTS_QUEUE, { connection: deps.redis });
  await costScheduler.upsertJobScheduler('cost-expire-imports', { pattern: '15 * * * *' }, { name: 'cost.expire-imports' });
  startIngestWorker(deps);
  startCostWorker(costDeps);
  await registerProfitSchedulers(profitDeps);
  startProfitWorker(profitDeps);
  // 007：企业微信推送与 AI 体检（体检完成后推送报告摘要）；运营告警推到运营群
  registerOpsSink(loadDiagnosisPushConfig().opsWebhook);
  const pushDeps = createPushDeps({ db: deps.db, redis: deps.redis });
  startPushSendWorker(pushDeps);
  const diagnosisDeps = createDiagnosisDeps({ db: deps.db, redis: deps.redis, stores: deps.stores, visible: profitDeps.visible }, process.env, (scope, runId) => pushReport(pushDeps, scope, runId).then(() => undefined));
  startDiagnosisWorker(diagnosisDeps);
  await registerPushSchedulers(deps.redis);
  startPushCronWorker(pushDeps, { db: deps.db, stores: deps.stores, visible: profitDeps.visible }, diagnosisDeps);
  const bus = new EventBus(deps.redis);
  subscribeIngestEvents(bus, deps, acker);
  subscribeCostEvents(bus, costDeps);
  subscribeCostPurge(bus, costDeps, acker);
  subscribeProfitEvents(bus, profitDeps);
  subscribeProfitPurge(bus, profitDeps, acker);
  subscribePushEvents(bus, pushDeps);
  subscribeDiagnosisPurge(bus, deps.db, acker);
  bus.startWorkers();
  startOutboxLoop(deps.db, deps.redis, bus);
  safeLog('info', 'worker.started', { queues: [INGEST_QUEUE, INGEST_EVENTS_QUEUE, COSTS_QUEUE, PROFIT_QUEUE, 'diagnosis', 'push-send', 'push-cron', 'push-events'] });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: Error) => {
    safeLog('error', 'worker.crashed', {}, e);
    process.exit(1);
  });
}
