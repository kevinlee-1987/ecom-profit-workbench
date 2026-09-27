import { z } from 'zod';
import { jobId } from '../../shared/job-id.js';

/** 成本队列 `costs`（004 research R1）：导入的预览、提交、过期清理都走这里 */
export const COSTS_QUEUE = 'costs';
/** 事件接收队列（003 shared/events.ts 的对照表）：ingest.completed、store.purge、tenant.purge */
export const COST_EVENTS_QUEUE = 'cost-events';

export const COST_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
};

export const importJobPayload = z.object({ tenantId: z.string().min(1), batchId: z.string().min(1) });
export type ImportJobPayload = z.infer<typeof importJobPayload>;

export const costJobIds = {
  preview: (batchId: string) => jobId('cost-preview', batchId),
  commit: (batchId: string) => jobId('cost-commit', batchId),
};
