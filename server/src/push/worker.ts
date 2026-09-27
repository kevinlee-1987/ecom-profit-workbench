import { Queue, Worker } from 'bullmq';
import type { DashboardDeps } from '../dashboard/access.js';
import type { DiagnosisDeps } from '../diagnosis/deps.js';
import { purgeExpiredDiagnosis } from '../diagnosis/jobs/retention.js';
import { weeklyFanout } from '../diagnosis/jobs/weekly-fanout.js';
import { PUSH_CRON_QUEUE, type PushDeps } from './deps.js';
import { dailyFanout } from './jobs/daily-fanout.js';
import { syncStaleScan } from './jobs/sync-stale-scan.js';

/**
 * 007 的定时任务（contracts/push-and-jobs.md 第 1 节），全部在队列 push-cron 上，cron 带 tz: Asia/Shanghai；
 * 任务名固定，重复注册不会产生多份（upsertJobScheduler）；任务本身都可以重复执行（去重键 / 唯一索引）。
 */
export const PUSH_SCHEDULES = [
  { id: 'push-daily-fanout', name: 'push.daily-fanout', repeat: { pattern: '0 9 * * *', tz: 'Asia/Shanghai' } },
  { id: 'diagnosis-weekly-fanout', name: 'diagnosis.weekly-fanout', repeat: { pattern: '0 9-23 * * 1', tz: 'Asia/Shanghai' } },
  { id: 'push-sync-stale-scan', name: 'push.sync-stale-scan', repeat: { pattern: '*/10 * * * *', tz: 'Asia/Shanghai' } },
  { id: 'diagnosis-retention', name: 'diagnosis.retention', repeat: { pattern: '30 3 * * *', tz: 'Asia/Shanghai' } },
] as const;

export async function registerPushSchedulers(redis: PushDeps['redis']): Promise<void> {
  const q = new Queue(PUSH_CRON_QUEUE, { connection: redis });
  for (const s of PUSH_SCHEDULES) await q.upsertJobScheduler(s.id, s.repeat, { name: s.name });
}

export function startPushCronWorker(push: PushDeps, dash: DashboardDeps, diagnosis: DiagnosisDeps): Worker {
  return new Worker(
    PUSH_CRON_QUEUE,
    async (job) => {
      switch (job.name) {
        case 'push.daily-fanout':
          return dailyFanout({ ...push, ...dash });
        case 'diagnosis.weekly-fanout':
          return weeklyFanout(diagnosis);
        case 'push.sync-stale-scan':
          return syncStaleScan(push);
        case 'diagnosis.retention':
          return purgeExpiredDiagnosis(push.db);
        default:
          return null;
      }
    },
    { connection: push.redis },
  );
}
