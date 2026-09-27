import { z } from 'zod';
import { jobId } from '../../shared/job-id.js';

/**
 * 利润队列 `profit` 的任务定义（005 T018、contracts/jobs.md）。
 * jobId 在契约的去重键后面加上触发它的事件 ID：同一事件重复投递时去重，不同事件各自执行
 * （重算是幂等的，多执行一次只会多花一点时间，而按契约原样去重会在任务执行期间吞掉新的变更）。
 * 失败策略：ProfitInputError 属于数据问题，在任务内部跳过对应订单并告警；其他错误指数退避重试 3 次。
 */
export const PROFIT_QUEUE = 'profit';
export const PROFIT_EVENTS_QUEUE = 'profit-events';

export const PROFIT_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const base = { tenantId: z.string().min(1), storeId: z.string().min(1) };

export const recalcPayload = z.object({ ...base, dates: z.array(date).min(1).max(1000), reason: z.string().max(100).default('recalc') });
export const allocatePromoPayload = z.object({ ...base, dates: z.array(date).min(1).max(1000) });
export const reconcilePayload = z.object({ ...base, dateFrom: date, dateTo: date });
export const applyRefundsPayload = z.object({ ...base, orderIds: z.array(z.string().min(1)).min(1).max(10_000) });
export const aggregatePayload = z.object({ ...base, dates: z.array(date).min(1).max(1000) });
export const breakevenPayload = z.object({ ...base, asOfDate: date.optional() });
export const fullRebuildPayload = z.object({ ...base, dateFrom: date.optional(), dateTo: date.optional(), reason: z.string().min(1).max(200) });
export const cleanupRunsPayload = z.object(base);

export const PROFIT_JOBS = {
  'recalc-orders': recalcPayload,
  'allocate-promo': allocatePromoPayload,
  reconcile: reconcilePayload,
  'apply-refunds': applyRefundsPayload,
  'aggregate-daily': aggregatePayload,
  breakeven: breakevenPayload,
  'full-rebuild': fullRebuildPayload,
  'cleanup-runs': cleanupRunsPayload,
} as const;
export type ProfitJobName = keyof typeof PROFIT_JOBS;
export type ProfitPayload<N extends ProfitJobName> = z.input<(typeof PROFIT_JOBS)[N]>;

/** 契约中的去重键 + 触发来源 */
export const profitJobId = (name: ProfitJobName, storeId: string, key: string, source: string) => jobId(name, storeId, key, source);

/** 利润队列（便于测试替换） */
export interface ProfitQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string } & Record<string, unknown>): Promise<unknown>;
}

export async function enqueue<N extends ProfitJobName>(queue: ProfitQueue, name: N, payload: ProfitPayload<N>, key: string, source: string): Promise<void> {
  await queue.add(name, payload as Record<string, unknown>, { ...PROFIT_JOB_OPTIONS, jobId: profitJobId(name, payload.storeId, key, source) });
}
