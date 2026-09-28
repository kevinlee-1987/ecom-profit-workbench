import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createJob, transition } from '../../src/core/jobs';
import { pauseKind } from '../../src/core/pauses';
import { buildStatus } from '../../src/core/status';
import type { TargetInfo } from '../../src/core/adapter';
import type { StatusSource } from '../../src/core/status';
import { setLocal, updateLocal } from '../../src/storage/local';
import { DEFAULT_REMOTE_CONFIG } from '../../src/storage/types';

const T: TargetInfo[] = [
  { target: { kind: 'ORDER' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
  { target: { kind: 'PRODUCT' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
];
const SRC: StatusSource = { platform: 'PDD', label: '拼多多', loginUrl: 'http://localhost:3299/login', targets: () => T };
const job = (kind: 'ORDER' | 'PRODUCT', from: string, purpose: 'MANUAL' | 'BACKFILL' = 'MANUAL') =>
  createJob({ roundId: 'r', platform: 'PDD', storeId: 's1', platformStoreId: 'P1', kind, purpose, rangeFrom: from, rangeTo: from, transport: 'BACKGROUND' });
const HAPPY = ['EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER', 'DONE'] as const;

beforeEach(() => {
  fakeBrowser.runtime.getManifest = () => ({ manifest_version: 3, name: 't', version: '0.1.0' });
});

/** 002 T031：同步状态与角标 */
describe('同步状态', () => {
  it('每类的上次成功时间和条数；同步中角标「…」；回填不影响「立即同步」', async () => {
    const a = await job('ORDER', '2026-09-27');
    for (const to of HAPPY) await transition(a.job.jobId, to, to === 'DONE' ? { result: { status: 'SUCCEEDED', rowCount: 12, sellerMessage: null } } : {});
    await job('PRODUCT', '2026-09-27', 'BACKFILL');
    const v = await buildStatus(SRC, 's1');
    expect(v.kinds.find((k) => k.key === 'ORDER')).toMatchObject({ lastRowCount: 12, running: false, last: { state: 'DONE' } });
    expect(v.kinds.find((k) => k.key === 'PRODUCT')?.running).toBe(true);
    expect(v).toMatchObject({ syncing: true, roundRunning: false, badge: '…', alerts: [] });
  });

  it('同一类连续失败 3 次：给出能读懂的原因和「重试」，角标「!」', async () => {
    const a = await job('ORDER', '2026-09-27');
    for (let i = 0; i < 3; i++) {
      await transition(a.job.jobId, 'FAILED', { errorCode: 'RATE_LIMITED' });
      if (i < 2) await transition(a.job.jobId, 'QUEUED');
    }
    const v = await buildStatus(SRC, 's1');
    expect(v.alerts).toEqual([expect.objectContaining({ kind: 'REPEATED_FAILURE', retryKey: 'ORDER', message: expect.stringContaining('操作太频繁') })]);
    expect(v.badge).toBe('!');
  });

  it('暂停的类别、登录过期、需要升级、只读成员都给出提醒', async () => {
    await pauseKind('PDD', 's1', 'PRODUCT', undefined, 'SELF_CHECK_FAILED:HEADER_NOT_FOUND');
    await updateLocal('scheduler', (s) => ({
      ...s,
      platformLogins: { 'PDD/default': { state: 'EXPIRED', loginUrl: 'http://localhost:3299/login', checkedAt: new Date().toISOString() } },
      remoteConfig: { ...DEFAULT_REMOTE_CONFIG, minVersion: '9.0.0' },
      readOnlyMember: true,
    }));
    const v = await buildStatus(SRC, 's1');
    expect(v.alerts.map((a) => a.kind).sort()).toEqual(['KIND_PAUSED', 'LOGIN_EXPIRED', 'READ_ONLY', 'UPGRADE_REQUIRED']);
    expect(v.alerts.find((a) => a.kind === 'KIND_PAUSED')).toMatchObject({ retryKey: 'PRODUCT', message: '商品数据：报表格式变化，已暂停该类同步' });
    expect(v.alerts.find((a) => a.kind === 'LOGIN_EXPIRED')?.loginUrl).toBe('http://localhost:3299/login');
    expect(v.badge).toBe('!');
  });

  it('回填进度按最慢的一类计', async () => {
    await setLocal('backfill', [
      { storeId: 's1', kind: 'ORDER', targetFrom: '2026-07-01', targetTo: '2026-09-28', doneRanges: [['2026-08-29', '2026-09-28']] },
      { storeId: 's1', kind: 'PRODUCT', targetFrom: '2026-07-01', targetTo: '2026-09-28', doneRanges: [] },
    ]);
    expect((await buildStatus(SRC, 's1')).backfill).toEqual({ doneDays: 0, totalDays: 90 });
  });
});
