import { pathToFileURL } from 'node:url';
import { DelayedError, Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { IngestDeps } from './ingest/deps.js';
import { createIngestDeps } from './ingest/factory.js';
import { markFailed, processBatch, RetryLaterError } from './ingest/jobs/process.js';
import { INGEST_JOB_OPTIONS, INGEST_QUEUE, processPayload } from './ingest/jobs/queue.js';
import { replayUnemitted } from './ingest/jobs/outbox.js';
import { sweepIncoming } from './ingest/jobs/sweep-incoming.js';
import { log } from './shared/log.js';
import { assertNoStubsInProduction } from './shared/stubs.js';

/**
 * worker 进程入口（005 T021、003 T026）。与 web 分进程部署，但必须同机（共享 incoming 目录）。
 * 启动顺序：替身检查 → 组装依赖 → 补发未发出的事件 → 注册定时任务 → 开始消费队列。
 */
export async function ingestProcessor(deps: IngestDeps, job: Job, token?: string): Promise<unknown> {
  switch (job.name) {
    case 'ingest.process': {
      const payload = processPayload.parse(job.data);
      try {
        return await processBatch(deps, payload);
      } catch (e) {
        if (e instanceof RetryLaterError) {
          await job.moveToDelayed(Date.now() + e.delayMs, token);
          throw new DelayedError();
        }
        throw e;
      }
    }
    case 'ingest.sweep-incoming':
      return sweepIncoming(deps.incoming);
    default:
      throw new UnrecoverableError(`未知的入库任务：${job.name}`);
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
      markFailed(deps, parsed.data, err).catch((e: Error) => log('error', 'ingest.markFailed', { error: e.message }));
    }
  });
  return worker;
}

async function main(): Promise<void> {
  assertNoStubsInProduction();
  const deps = createIngestDeps();
  assertNoStubsInProduction(); // 组装依赖时替身才会登记，再检查一次
  await replayUnemitted(deps);
  const scheduler = new Queue(INGEST_QUEUE, { connection: deps.redis });
  await scheduler.upsertJobScheduler('ingest-sweep-incoming', { pattern: '0 * * * *' }, { name: 'ingest.sweep-incoming' });
  startIngestWorker(deps);
  log('info', 'worker.started', { queues: [INGEST_QUEUE] });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: Error) => {
    log('error', 'worker.crashed', { error: e.message });
    process.exit(1);
  });
}
