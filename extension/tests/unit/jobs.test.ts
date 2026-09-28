import { describe, expect, it } from 'vitest';
import { backoffMs, canTransition, cleanupFinished, createJob, getJob, isRunnable, JobTransitionError, MAX_ATTEMPTS, transition, type NewJob } from '../../src/core/jobs';
import { getLocal, setLocal } from '../../src/storage/local';
import type { JobState } from '../../src/storage/types';

const base: NewJob = { roundId: 'r1', platform: 'PDD', storeId: 's1', platformStoreId: 'P1', kind: 'ORDER', purpose: 'MANUAL', rangeFrom: '2026-09-01', rangeTo: '2026-09-07', transport: 'BACKGROUND' };
const HAPPY: JobState[] = ['QUEUED', 'EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER', 'DONE'];

/** 002 T009：SyncJob 状态机 */
describe('SyncJob 状态机', () => {
  it('正常路径逐步前进，每一步都已写入存储', async () => {
    const { job } = await createJob(base);
    expect(job.jobId).toBe('s1:ORDER::2026-09-01:2026-09-07:MANUAL');
    for (const to of HAPPY.slice(1)) {
      await transition(job.jobId, to);
      // 模拟 Service Worker 重启：只从存储里读
      expect((await getJob(job.jobId))?.state).toBe(to);
    }
  });

  it('非法迁移抛错且不写入：跳步、从终态出发、非上传步骤拒收', async () => {
    const { job } = await createJob(base);
    await expect(transition(job.jobId, 'DOWNLOADING')).rejects.toBeInstanceOf(JobTransitionError);
    expect((await getJob(job.jobId))?.state).toBe('QUEUED');
    await expect(transition(job.jobId, 'REJECTED')).rejects.toBeInstanceOf(JobTransitionError);
    for (const to of HAPPY.slice(1)) await transition(job.jobId, to);
    for (const to of ['QUEUED', 'FAILED', 'UPLOADING'] as const) await expect(transition(job.jobId, to)).rejects.toBeInstanceOf(JobTransitionError);
  });

  it('每个进行中状态都能进入 FAILED / ABORTED_STORE_CHANGED / SKIPPED_LOGIN / PAUSED_FORMAT / SPLIT；REJECTED 只能来自上传两步', () => {
    const active: JobState[] = HAPPY.slice(0, -1);
    for (const s of active) {
      for (const to of ['FAILED', 'ABORTED_STORE_CHANGED', 'SKIPPED_LOGIN', 'PAUSED_FORMAT', 'SPLIT'] as const) expect(canTransition(s, to)).toBe(true);
      expect(canTransition(s, 'REJECTED')).toBe(s === 'UPLOADING' || s === 'WAITING_SERVER');
    }
    expect(canTransition('SKIPPED_LOGIN', 'QUEUED')).toBe(true);
    expect(canTransition('PAUSED_FORMAT', 'QUEUED')).toBe(true);
    expect(canTransition('PAUSED_FORMAT', 'UPLOADING')).toBe(false);
    for (const s of ['DONE', 'REJECTED', 'ABORTED_STORE_CHANGED', 'SPLIT'] as const) expect(canTransition(s, 'QUEUED')).toBe(false);
  });

  it('FAILED 记下失败前的步骤；到了重试时间可以回到那一步；间隔 1、2、4…分钟，上限 60 分钟', async () => {
    const t0 = new Date('2026-09-28T00:00:00Z');
    const { job } = await createJob(base, t0);
    await transition(job.jobId, 'EXPORT_REQUESTED', {}, t0);
    await transition(job.jobId, 'WAITING_EXPORT', {}, t0);
    await transition(job.jobId, 'DOWNLOADING', {}, t0);
    const failed = await transition(job.jobId, 'FAILED', { errorCode: 'NETWORK' }, t0);
    expect(failed).toMatchObject({ attempts: 1, resumeFrom: 'DOWNLOADING', nextAttemptAt: '2026-09-28T00:01:00.000Z' });
    expect(isRunnable(failed, t0)).toBe(false);
    expect(isRunnable(failed, new Date('2026-09-28T00:01:00Z'))).toBe(true);
    await transition(job.jobId, 'DOWNLOADING', {}, t0);
    expect([1, 2, 3, 4, 7, 8, 20].map((a) => backoffMs(a) / 60_000)).toEqual([1, 2, 4, 8, 60, 60, 60]);
  });

  it('超过重试次数后不再自动重试', async () => {
    const { job } = await createJob(base);
    let j = job;
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      j = await transition(job.jobId, 'FAILED', { nextAttemptAt: '2000-01-01T00:00:00.000Z' });
      if (i < MAX_ATTEMPTS - 1) j = await transition(job.jobId, 'QUEUED');
    }
    expect(j.attempts).toBe(MAX_ATTEMPTS);
    expect(isRunnable(j, new Date())).toBe(false);
  });

  it('同一个 jobId 有未结束的任务时不重复创建；结束后可以重新创建', async () => {
    const a = await createJob(base);
    const b = await createJob({ ...base, roundId: 'r2' });
    expect(b).toMatchObject({ created: false, job: { roundId: 'r1' } });
    for (const to of HAPPY.slice(1)) await transition(a.job.jobId, to);
    const c = await createJob({ ...base, roundId: 'r3' });
    expect(c).toMatchObject({ created: true, job: { roundId: 'r3', state: 'QUEUED' } });
  });

  it('暂停、因登录过期跳过的同名任务会被新任务替换（卖家点「重试」、登录恢复后重新同步）', async () => {
    for (const held of ['PAUSED_FORMAT', 'SKIPPED_LOGIN'] as const) {
      const a = await createJob({ ...base, roundId: `h-${held}` });
      await transition(a.job.jobId, held);
      const b = await createJob({ ...base, roundId: `r-${held}` });
      expect(b).toMatchObject({ created: true, job: { state: 'QUEUED', roundId: `r-${held}`, attempts: 0 } });
      for (const to of HAPPY.slice(1)) await transition(b.job.jobId, to);
    }
  });

  it('并发迁移同一个任务不会互相覆盖', async () => {
    const { job } = await createJob(base);
    const other = await createJob({ ...base, kind: 'PRODUCT' });
    await Promise.all([transition(job.jobId, 'EXPORT_REQUESTED'), transition(other.job.jobId, 'EXPORT_REQUESTED')]);
    const jobs = await getLocal('jobs');
    expect(Object.values(jobs).map((j) => j.state)).toEqual(['EXPORT_REQUESTED', 'EXPORT_REQUESTED']);
  });

  it('结束超过 7 天的任务被清理，进行中的保留', async () => {
    const old = new Date(Date.now() - 8 * 86_400_000);
    const { job } = await createJob(base, old);
    for (const to of HAPPY.slice(1)) await transition(job.jobId, to, {}, old);
    await createJob({ ...base, kind: 'BILL', subKind: 'FUND_DETAIL' }, old);
    expect(await cleanupFinished()).toBe(1);
    expect(Object.keys(await getLocal('jobs'))).toEqual(['s1:BILL:FUND_DETAIL:2026-09-01:2026-09-07:MANUAL']);
    await setLocal('jobs', {});
  });
});

describe('存储', () => {
  it('旧版本存下的调度状态缺字段时用默认值补齐', async () => {
    await setLocal('scheduler', { nextRegularAt: '2026-09-28T00:00:00.000Z' } as never);
    const s = await getLocal('scheduler');
    expect(s).toMatchObject({ nextRegularAt: '2026-09-28T00:00:00.000Z', pausedKinds: {}, pausedStores: {}, pendingRounds: {} });
  });
});
