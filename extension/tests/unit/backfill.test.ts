import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAdapter } from '../../src/core/adapter';
import { backfillDone, continueBackfill, mergeRanges, startBackfill } from '../../src/core/backfill';
import { createJob, listJobs } from '../../src/core/jobs';
import { acquireStoreLock, releaseStoreLock } from '../../src/core/locks';
import { pump } from '../../src/core/sync-runner';
import { getLocal, updateLocal } from '../../src/storage/local';
import { startMockPdd } from '../mock-pdd/server';
import { fakeClock, fakeServer, loggedInAndBound, useMockAdapter } from './engine-helpers';

let mock: Awaited<ReturnType<typeof startMockPdd>>;
beforeAll(async () => {
  mock = await startMockPdd(3299);
});
afterAll(() => mock.close());

const binding = { storeId: 's1', platform: 'PDD' as const, platformStoreId: 'P1', storeName: '模拟店铺 A', syncEnabled: true };

beforeEach(async () => {
  useMockAdapter();
  await loggedInAndBound();
});

/** 002 T034：首次绑定后回填 90 天 */
describe('历史回填', () => {
  it('按单次最大天数切段，从近到远；类别按 订单 → 资金明细 → 推广 → 商品；段与段之间 20–60 秒', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    const adapter = getAdapter('PDD');
    if (!adapter) throw new Error('no adapter');
    await startBackfill(binding, adapter, clock.now());
    const ranges: string[] = [];
    for (let i = 0; i < 20 && !(await backfillDone('s1')); i++) {
      if (await continueBackfill(clock.now(), () => 0)) await pump(clock);
      else clock.advance(20_000);
    }
    expect(await backfillDone('s1')).toBe(true);
    for (const u of srv.uploads) ranges.push(`${u.fields['kind']} ${u.fields['rangeFrom']}~${u.fields['rangeTo']}`);
    // 90 天、每段最多 31 天：3 段 × 4 类
    expect(ranges).toEqual([
      'ORDER 2026-08-29~2026-09-28',
      'ORDER 2026-07-29~2026-08-28',
      'ORDER 2026-07-01~2026-07-28',
      'BILL 2026-08-29~2026-09-28',
      'BILL 2026-07-29~2026-08-28',
      'BILL 2026-07-01~2026-07-28',
      'PROMO 2026-08-29~2026-09-28',
      'PROMO 2026-07-29~2026-08-28',
      'PROMO 2026-07-01~2026-07-28',
      'PRODUCT 2026-08-29~2026-09-28',
      'PRODUCT 2026-07-29~2026-08-28',
      'PRODUCT 2026-07-01~2026-07-28',
    ]);
    expect(new Set((await listJobs()).map((j) => j.purpose))).toEqual(new Set(['BACKFILL']));
    // 全部完成后停止回填
    expect(await continueBackfill(clock.now())).toBe(false);
    expect((await getLocal('scheduler')).backfillNextAt).toBeNull();
  }, 60_000);

  it('段与段之间要等随机间隔：刚发起一段后立刻再调用不会发起', async () => {
    fakeServer();
    const clock = fakeClock();
    const adapter = getAdapter('PDD');
    if (!adapter) throw new Error('no adapter');
    await startBackfill(binding, adapter, clock.now());
    expect(await continueBackfill(clock.now(), () => 0.5)).toBe(true);
    await pump(clock);
    expect(await continueBackfill(clock.now())).toBe(false);
    clock.advance(40_000);
    expect(await continueBackfill(clock.now())).toBe(true);
  });

  it('断点续传：已完成的日期段不再上传（浏览器重启后从 doneRanges 继续）', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    const adapter = getAdapter('PDD');
    if (!adapter) throw new Error('no adapter');
    await startBackfill(binding, adapter, clock.now());
    await updateLocal('backfill', (list) => list.map((b) => (b.kind === 'ORDER' ? { ...b, doneRanges: [['2026-07-29', '2026-09-28']] } : b)));
    await continueBackfill(clock.now());
    await pump(clock);
    expect(srv.uploads.map((u) => `${u.fields['kind']} ${u.fields['rangeFrom']}`)).toEqual(['ORDER 2026-07-01']);
  });

  it('这家店有日常同步在进行（持有店铺锁或有进行中的任务）时不发起回填', async () => {
    fakeServer();
    const clock = fakeClock();
    const adapter = getAdapter('PDD');
    if (!adapter) throw new Error('no adapter');
    await startBackfill(binding, adapter, clock.now());
    await acquireStoreLock('s1', 'regular-round', 'REGULAR', clock.now());
    expect(await continueBackfill(clock.now())).toBe(false);
    await releaseStoreLock('s1', 'regular-round');
    await createJob({ roundId: 'x', platform: 'PDD', storeId: 's1', platformStoreId: 'P1', kind: 'ORDER', purpose: 'REGULAR', rangeFrom: '2026-09-28', rangeTo: '2026-09-28', transport: 'BACKGROUND' }, clock.now());
    expect(await continueBackfill(clock.now())).toBe(false);
  });

  it('合并相邻或重叠的日期段', () => {
    expect(
      mergeRanges([
        ['2026-09-10', '2026-09-20'],
        ['2026-09-01', '2026-09-09'],
        ['2026-09-15', '2026-09-25'],
        ['2026-10-01', '2026-10-02'],
      ]),
    ).toEqual([
      ['2026-09-01', '2026-09-25'],
      ['2026-10-01', '2026-10-02'],
    ]);
  });
});
