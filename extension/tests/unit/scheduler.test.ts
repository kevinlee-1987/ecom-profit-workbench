import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { listJobs } from '../../src/core/jobs';
import { ALARMS, ensureAlarms, nextRegularDelayMs, onAlarm } from '../../src/core/scheduler';
import { getLocal, setLocal, updateLocal } from '../../src/storage/local';
import { DEFAULT_REMOTE_CONFIG } from '../../src/storage/types';
import { startMockPdd } from '../mock-pdd/server';
import { control, fakeClock, fakeServer, loggedInAndBound, useMockAdapter } from './engine-helpers';

let mock: Awaited<ReturnType<typeof startMockPdd>>;
beforeAll(async () => {
  mock = await startMockPdd(3299);
});
afterAll(() => mock.close());

beforeEach(async () => {
  useMockAdapter();
  await loggedInAndBound();
});

const MIN = 60_000;

/** 002 T026：调度 */
describe('调度', () => {
  it('下一次日常同步落在远程配置的最短和最长间隔之间（默认 2–4 小时）', async () => {
    expect(await nextRegularDelayMs(() => 0)).toBe(120 * MIN);
    expect(await nextRegularDelayMs(() => 1)).toBe(240 * MIN);
    await updateLocal('scheduler', (s) => ({ ...s, remoteConfig: { ...DEFAULT_REMOTE_CONFIG, intervals: { regularMinMinutes: 30, regularMaxMinutes: 45, promoMinutes: 60, realtimeMinutes: 15 } } }));
    const d = await nextRegularDelayMs();
    expect(d).toBeGreaterThanOrEqual(30 * MIN);
    expect(d).toBeLessThanOrEqual(45 * MIN);
  });

  it('启动时：从没同步过（或已经过了应同步的时间）→ 1 分钟内补一次；推广每 60 分钟、实时每 15 分钟', async () => {
    fakeServer();
    const now = new Date();
    await ensureAlarms(now);
    const regular = await fakeBrowser.alarms.get(ALARMS.regular);
    expect((regular?.scheduledTime ?? 0) - now.getTime()).toBeLessThanOrEqual(5 * MIN);
    expect((await fakeBrowser.alarms.get(ALARMS.promo))?.periodInMinutes).toBe(60);
    expect((await fakeBrowser.alarms.get(ALARMS.realtime))?.periodInMinutes).toBe(15);
    // 还没到时间：按原计划，不提前
    await fakeBrowser.alarms.clear(ALARMS.regular);
    const later = new Date(now.getTime() + 90 * MIN);
    await updateLocal('scheduler', (s) => ({ ...s, nextRegularAt: later.toISOString() }));
    await ensureAlarms(now);
    expect((await fakeBrowser.alarms.get(ALARMS.regular))?.scheduledTime).toBe(later.getTime());
  });

  it('日常同步闹钟：先安排下一次（2–4 小时后），再同步四类报表', async () => {
    const srv = fakeServer();
    const clock = fakeClock(new Date());
    const now = clock.now();
    await onAlarm(ALARMS.regular, now, clock);
    const next = (await fakeBrowser.alarms.get(ALARMS.regular))?.scheduledTime ?? 0;
    expect(next - now.getTime()).toBeGreaterThanOrEqual(120 * MIN);
    expect(next - now.getTime()).toBeLessThanOrEqual(240 * MIN);
    expect((await listJobs()).map((j) => [j.purpose, j.state])).toEqual([
      ['REGULAR', 'DONE'],
      ['REGULAR', 'DONE'],
      ['REGULAR', 'DONE'],
      ['REGULAR', 'DONE'],
    ]);
    expect(srv.uploads).toHaveLength(4);
  }, 60_000);

  it('错过的闹钟连着触发多次：同一店铺只有一轮（US3-2、FR-015）', async () => {
    fakeServer();
    const clock = fakeClock(new Date());
    await Promise.all([onAlarm(ALARMS.regular, clock.now(), clock), onAlarm(ALARMS.regular, clock.now(), clock), onAlarm(ALARMS.regular, clock.now(), clock)]);
    const rounds = new Set((await listJobs()).map((j) => j.roundId));
    expect(rounds.size).toBe(1);
    expect(await listJobs()).toHaveLength(4);
  }, 60_000);

  it('推广闹钟只同步推广报表；被远程停用的类别不入队', async () => {
    fakeServer({ config: { ...DEFAULT_REMOTE_CONFIG, disabledKinds: ['PRODUCT'] } });
    const clock = fakeClock(new Date());
    await onAlarm(ALARMS.promo, clock.now(), clock);
    expect((await listJobs()).map((j) => [j.purpose, j.kind])).toEqual([['PROMO_HOURLY', 'PROMO']]);
    await setLocal('jobs', {});
    await updateLocal('scheduler', (s) => ({ ...s, remoteConfigFetchedAt: null }));
    await onAlarm(ALARMS.regular, clock.now(), clock);
    expect((await listJobs()).map((j) => j.kind)).toEqual(['ORDER', 'BILL', 'PROMO']);
  }, 60_000);

  it('拼多多未登录时不入队；登录恢复后 5 分钟内补一次日常同步（US4-3）', async () => {
    fakeServer();
    await control({ session: null });
    const t0 = new Date();
    await onAlarm(ALARMS.regular, t0);
    expect(await listJobs()).toHaveLength(0);
    expect((await getLocal('scheduler')).platformLogins['PDD/default']?.state).toBe('EXPIRED');
    // tick 在登录过期期间每分钟检查一次
    expect(await fakeBrowser.alarms.get(ALARMS.tick)).toBeDefined();
    await control({ session: { storeId: 'P1', storeName: '模拟店铺 A' } });
    const t1 = new Date(t0.getTime() + MIN);
    await onAlarm(ALARMS.tick, t1);
    expect((await getLocal('scheduler')).platformLogins['PDD/default']?.state).toBe('OK');
    const next = (await fakeBrowser.alarms.get(ALARMS.regular))?.scheduledTime ?? 0;
    expect(next - t1.getTime()).toBeLessThanOrEqual(5 * MIN);
  });

  it('今日实时推广花费：发给服务端；拼多多未登录时跳过', async () => {
    const sent: unknown[] = [];
    fakeServer();
    const { setApiFetch } = await import('../../src/core/api-client');
    setApiFetch(async (url, init) => {
      if (url.endsWith('/api/ingest/promo-realtime')) sent.push(JSON.parse(String(init.body)));
      return new Response(url.endsWith('/api/extension/config') ? JSON.stringify(DEFAULT_REMOTE_CONFIG) : null, { status: url.endsWith('/api/extension/config') ? 200 : 204 });
    });
    await onAlarm(ALARMS.realtime);
    expect(sent).toEqual([expect.objectContaining({ storeId: 's1', platformStoreId: 'P1', plans: [expect.objectContaining({ planId: 'PL1', spend: '12.30' })] })]);
    await control({ session: null });
    await onAlarm(ALARMS.realtime);
    expect(sent).toHaveLength(1);
  });
});
