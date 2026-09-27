import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { EventBus } from '../shared/events.js';
import { log } from '../shared/log.js';
import type { CostDeps } from './deps.js';
import { refreshCatalog } from './jobs/catalog-refresh.js';
import { runCommit } from './jobs/commit.js';
import { expireImports } from './jobs/expire-imports.js';
import { markImportFailed, runPreview } from './jobs/preview.js';
import { COST_EVENTS_QUEUE, COST_JOB_OPTIONS, COSTS_QUEUE, importJobPayload } from './jobs/queue.js';

/** 成本队列的任务分发（004 research R1） */
export async function costProcessor(deps: CostDeps, job: Job): Promise<unknown> {
  switch (job.name) {
    case 'cost.preview':
      return runPreview(deps, importJobPayload.parse(job.data));
    case 'cost.commit':
      return runCommit(deps, importJobPayload.parse(job.data));
    case 'cost.expire-imports':
      return expireImports(deps.db);
    default:
      throw new UnrecoverableError(`未知的成本任务：${job.name}`);
  }
}

export function startCostWorker(deps: CostDeps, concurrency = 2): Worker {
  const worker = new Worker(COSTS_QUEUE, (job) => costProcessor(deps, job), { connection: deps.redis, concurrency });
  worker.on('failed', (job, err) => {
    if (!job || (job.name !== 'cost.preview' && job.name !== 'cost.commit')) return;
    if (job.attemptsMade < (job.opts.attempts ?? COST_JOB_OPTIONS.attempts) && !(err instanceof UnrecoverableError)) return;
    const parsed = importJobPayload.safeParse(job.data);
    if (parsed.success) markImportFailed(deps, parsed.data).catch((e: Error) => log('error', 'costs.markFailed', { error: e.name }));
  });
  return worker;
}

/** 004 的事件订阅（队列 cost-events）：订单入库后刷新 SKU 目录 */
export function subscribeCostEvents(bus: Pick<EventBus, 'subscribe'>, deps: CostDeps): void {
  bus.subscribe('ingest.completed', COST_EVENTS_QUEUE, async (payload) => {
    await refreshCatalog(deps.db, payload);
  });
}
