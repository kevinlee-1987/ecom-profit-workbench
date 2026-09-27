import { z } from 'zod';
import { jobId } from '../../shared/job-id.js';

/**
 * 入库队列 `ingest` 的任务定义（003 contracts/events-and-jobs.md、T023）。
 * 失败策略：数据类问题（个人信息、店铺不一致、格式不符、无法读取）由处理函数直接写入终态，不重试；
 * 系统错误抛出，按指数退避重试 3 次（共 4 次尝试），全部失败后记为 FAILED 并告警。
 */
export const INGEST_QUEUE = 'ingest';

export const INGEST_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
};

export const processPayload = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1), batchId: z.string().min(1) });
export const reparsePayload = z.object({
  tenantId: z.string().min(1),
  storeId: z.string().min(1),
  kind: z.enum(['ORDER', 'BILL', 'PROMO', 'PRODUCT']),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().min(1),
});
export type ProcessPayload = z.infer<typeof processPayload>;
export type ReparsePayload = z.infer<typeof reparsePayload>;

export const jobIds = {
  process: (batchId: string) => jobId('process', batchId),
  reparse: (storeId: string, kind: string) => jobId('reparse', storeId, kind),
  purge: (day: string) => jobId('purge', day),
  sweep: (hour: string) => jobId('sweep', hour),
};
