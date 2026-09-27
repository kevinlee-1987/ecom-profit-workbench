import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import { log } from '../shared/log.js';
import type { ProfitDeps } from './deps.js';
import { ProfitRetryLaterError, runProfitJob } from './jobs/process.js';
import { enqueue, PROFIT_JOBS, PROFIT_QUEUE, type ProfitJobName } from './jobs/queue.js';

const DAILY_BREAKEVEN = 'profit.daily-breakeven';

/** 利润队列的任务分发（005 T021）；拿不到店铺锁时推迟执行，不计入重试次数 */
export async function profitProcessor(deps: ProfitDeps, job: Job, token?: string): Promise<unknown> {
  if (job.name === DAILY_BREAKEVEN) return scheduleDailyBreakeven(deps, new Date().toISOString().slice(0, 10));
  if (!(job.name in PROFIT_JOBS)) throw new Error(`未知的利润任务：${job.name}`);
  try {
    return await runProfitJob(deps, job.name as ProfitJobName, job.data, job.id ?? job.name);
  } catch (e) {
    if (e instanceof ProfitRetryLaterError) {
      await job.moveToDelayed(Date.now() + e.delayMs, token);
      throw new DelayedError();
    }
    throw e;
  }
}

export function startProfitWorker(deps: ProfitDeps, concurrency = 4): Worker {
  const worker = new Worker(PROFIT_QUEUE, (job, token) => profitProcessor(deps, job, token), { connection: deps.redis, concurrency });
  worker.on('failed', (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) log('error', 'profit.job-failed', { jobName: job.name, error: err.name });
  });
  return worker;
}

/**
 * 每天 00:30（北京时间）为所有已有利润结果的店铺重算保本 ROI：统计期「截止到昨天」每天都会前移。
 * 系统级扫描只取 (tenantId, storeId)。
 */
export async function scheduleDailyBreakeven(deps: ProfitDeps, day: string): Promise<number> {
  const stores = await deps.db.$queryRaw<Array<{ tenantId: string; storeId: string }>>`SELECT "tenantId", "storeId" FROM "StoreProfitState"`;
  for (const s of stores) await enqueue(deps.queue, 'breakeven', { tenantId: s.tenantId, storeId: s.storeId }, day, 'daily');
  return stores.length;
}

export async function registerProfitSchedulers(deps: ProfitDeps): Promise<void> {
  const q = new Queue(PROFIT_QUEUE, { connection: deps.redis });
  await q.upsertJobScheduler('profit-daily-breakeven', { pattern: '30 0 * * *', tz: 'Asia/Shanghai' }, { name: DAILY_BREAKEVEN });
}
