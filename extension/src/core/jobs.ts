import { getLocal, updateLocal } from '../storage/local';
import type { JobPurpose, JobState, SyncJob } from '../storage/types';
import type { Platform, ReportKind, TransportMode } from './adapter';

/**
 * SyncJob 状态机（002 T009、data-model §A、research R7）：
 *
 *   QUEUED → EXPORT_REQUESTED → WAITING_EXPORT → DOWNLOADING → STRIPPING → UPLOADING → WAITING_SERVER → DONE
 *   进行中的任一步 → FAILED（可重试，带 resumeFrom）/ ABORTED_STORE_CHANGED / SKIPPED_LOGIN / PAUSED_FORMAT / SPLIT
 *   UPLOADING、WAITING_SERVER → REJECTED
 *   FAILED → 失败前的那一步（到了重试时间）；SKIPPED_LOGIN、PAUSED_FORMAT → QUEUED（登录恢复 / 解除暂停）
 *
 * 每次迁移都先写入 chrome.storage.local 再返回：Service Worker 随时可能被回收，重启后从保存的状态继续。
 */
export const ACTIVE_STATES: readonly JobState[] = ['QUEUED', 'EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER'];
/** 暂时停住、等待条件满足的状态 */
export const HELD_STATES: readonly JobState[] = ['FAILED', 'SKIPPED_LOGIN', 'PAUSED_FORMAT'];
/** 已结束：保留 7 天供面板显示历史 */
export const FINISHED_STATES: readonly JobState[] = ['DONE', 'REJECTED', 'ABORTED_STORE_CHANGED', 'SPLIT'];

export const MAX_ATTEMPTS = 8;
export const KEEP_FINISHED_MS = 7 * 86_400_000;

const NEXT: Partial<Record<JobState, JobState>> = {
  QUEUED: 'EXPORT_REQUESTED',
  EXPORT_REQUESTED: 'WAITING_EXPORT',
  WAITING_EXPORT: 'DOWNLOADING',
  DOWNLOADING: 'STRIPPING',
  STRIPPING: 'UPLOADING',
  UPLOADING: 'WAITING_SERVER',
  WAITING_SERVER: 'DONE',
};

export function canTransition(from: JobState, to: JobState, resumeFrom?: JobState): boolean {
  if (ACTIVE_STATES.includes(from)) {
    if (NEXT[from] === to || from === to) return true;
    if (to === 'FAILED' || to === 'ABORTED_STORE_CHANGED' || to === 'SKIPPED_LOGIN' || to === 'PAUSED_FORMAT' || to === 'SPLIT') return true;
    if (to === 'REJECTED') return from === 'UPLOADING' || from === 'WAITING_SERVER';
    // 导出任务丢失、下载地址失效、改用页面请求时回到起点重新导出
    if (to === 'QUEUED') return true;
    // 脱敏时 Service Worker 被回收：内存中的文件没了，重新下载
    if (from === 'STRIPPING' && to === 'DOWNLOADING') return true;
    return false;
  }
  if (from === 'FAILED') return to === 'QUEUED' || (resumeFrom !== undefined && to === resumeFrom) || to === 'ABORTED_STORE_CHANGED' || to === 'SKIPPED_LOGIN';
  if (from === 'SKIPPED_LOGIN' || from === 'PAUSED_FORMAT') return to === 'QUEUED' || to === 'ABORTED_STORE_CHANGED';
  return false;
}

export class JobTransitionError extends Error {
  constructor(from: JobState, to: JobState) {
    super(`非法的任务状态迁移：${from} → ${to}`);
    this.name = 'JobTransitionError';
  }
}

/** 重试间隔：1、2、4…分钟，上限 60 分钟（research R7） */
export function backoffMs(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts - 1), 60) * 60_000;
}

export interface NewJob {
  roundId: string;
  platform: Platform;
  storeId: string;
  platformStoreId: string;
  kind: ReportKind;
  subKind?: string;
  purpose: JobPurpose;
  rangeFrom: string;
  rangeTo: string;
  transport: TransportMode;
}

export const jobIdOf = (j: Pick<NewJob, 'storeId' | 'kind' | 'subKind' | 'rangeFrom' | 'rangeTo' | 'purpose'>): string =>
  [j.storeId, j.kind, j.subKind ?? '', j.rangeFrom, j.rangeTo, j.purpose].join(':');

export type StoredJob = SyncJob & { resumeFrom?: JobState };

/**
 * 创建任务；同一个 jobId 有进行中或等待重试的任务时不重复创建，返回已有的那个（手动和自动同步合并，US3-3）。
 * 已结束、暂停（PAUSED_FORMAT）、因登录过期跳过、已放弃重试的同名任务会被新任务替换（例如卖家点「重试」）。
 */
export async function createJob(input: NewJob, now: Date = new Date()): Promise<{ job: StoredJob; created: boolean }> {
  const jobId = jobIdOf(input);
  let result: { job: StoredJob; created: boolean } | null = null;
  await updateLocal('jobs', (jobs) => {
    const existing = jobs[jobId] as StoredJob | undefined;
    if (existing && (ACTIVE_STATES.includes(existing.state) || (existing.state === 'FAILED' && existing.attempts < MAX_ATTEMPTS))) {
      result = { job: existing, created: false };
      return jobs;
    }
    const iso = now.toISOString();
    const job: StoredJob = { ...input, jobId, state: 'QUEUED', attempts: 0, nextAttemptAt: iso, createdAt: iso, updatedAt: iso };
    result = { job, created: true };
    return { ...jobs, [jobId]: job };
  });
  if (!result) throw new Error('createJob: 未写入');
  return result;
}

/** 迁移状态并写入；patch 中的字段一并保存。非法迁移抛 JobTransitionError，不写入 */
export async function transition(jobId: string, to: JobState, patch: Partial<StoredJob> = {}, now: Date = new Date()): Promise<StoredJob> {
  let out: StoredJob | null = null;
  await updateLocal('jobs', (jobs) => {
    const job = jobs[jobId] as StoredJob | undefined;
    if (!job) throw new Error(`任务不存在：${jobId}`);
    if (!canTransition(job.state, to, job.resumeFrom)) throw new JobTransitionError(job.state, to);
    // 进入进行中的状态时默认立即可以推进；轮询类的步骤由调用方指定下一次时间
    const next: StoredJob = { ...job, nextAttemptAt: now.toISOString(), ...patch, state: to, updatedAt: now.toISOString() };
    if (to === 'FAILED') {
      // 调用方可以直接把次数设到上限（例如文件拆到 1 天仍过大，不再重试）
      next.attempts = (patch.attempts ?? job.attempts) + 1;
      next.resumeFrom = patch.resumeFrom ?? (ACTIVE_STATES.includes(job.state) ? job.state : job.resumeFrom);
      // 调用方可以指定重试时间（例如配额不足时按服务端给的 retryAfterSec），否则按逐步加大的间隔
      next.nextAttemptAt = patch.nextAttemptAt ?? new Date(now.getTime() + backoffMs(next.attempts)).toISOString();
    }
    out = next;
    return { ...jobs, [jobId]: next };
  });
  if (!out) throw new Error('transition: 未写入');
  return out;
}

/** 只改字段、不改状态（例如轮询次数、导出任务标识） */
export async function patchJob(jobId: string, patch: Partial<StoredJob>, now: Date = new Date()): Promise<StoredJob> {
  let out: StoredJob | null = null;
  await updateLocal('jobs', (jobs) => {
    const job = jobs[jobId] as StoredJob | undefined;
    if (!job) throw new Error(`任务不存在：${jobId}`);
    out = { ...job, ...patch, state: job.state, updatedAt: now.toISOString() };
    return { ...jobs, [jobId]: out };
  });
  if (!out) throw new Error('patchJob: 未写入');
  return out;
}

export async function getJob(jobId: string): Promise<StoredJob | undefined> {
  return (await getLocal('jobs'))[jobId] as StoredJob | undefined;
}

export async function listJobs(filter: (j: StoredJob) => boolean = () => true): Promise<StoredJob[]> {
  return Object.values(await getLocal('jobs'))
    .map((j) => j as StoredJob)
    .filter(filter)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** FAILED 且已超过重试次数：不再自动重试 */
export const gaveUp = (j: StoredJob): boolean => j.state === 'FAILED' && j.attempts >= MAX_ATTEMPTS;

/** 现在可以往下推进的任务：进行中且到了时间的（轮询类步骤有间隔），或到了重试时间、还没用完次数的 FAILED */
export const isRunnable = (j: StoredJob, now: Date): boolean =>
  (ACTIVE_STATES.includes(j.state) || (j.state === 'FAILED' && !gaveUp(j))) && new Date(j.nextAttemptAt).getTime() <= now.getTime();

/** 这一轮还有没结束的任务（进行中，或等待重试的 FAILED） */
export const isOpen = (j: StoredJob): boolean => ACTIVE_STATES.includes(j.state) || (j.state === 'FAILED' && !gaveUp(j));

/** 删除结束超过 7 天的任务，以及放弃重试超过 7 天的 FAILED；返回删除的数量 */
export async function cleanupFinished(now: Date = new Date()): Promise<number> {
  let removed = 0;
  await updateLocal('jobs', (jobs) => {
    const keep: Record<string, SyncJob> = {};
    for (const [id, j] of Object.entries(jobs)) {
      const old = now.getTime() - new Date(j.updatedAt).getTime() > KEEP_FINISHED_MS;
      if (old && (FINISHED_STATES.includes(j.state) || gaveUp(j as StoredJob))) removed++;
      else keep[id] = j;
    }
    return keep;
  });
  return removed;
}
