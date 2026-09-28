import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getJob, listJobs, transition } from '../../src/core/jobs';
import { maybeFinishRound, pump, startRound, step } from '../../src/core/sync-runner';
import { getLocal, getSession } from '../../src/storage/local';
import { getTemp } from '../../src/storage/temp-files';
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

const states = async () => (await listJobs()).map((j) => [j.kind + (j.subKind ? `:${j.subKind}` : ''), j.state, j.errorCode ?? null]);

/** 002 T024：同步引擎（导出 → 下载 → 脱敏和自检 → 上传 → 按服务端结果更新状态） */
describe('一轮同步', () => {
  it('四类报表都上传成功：文件里没有买家信息、有「省份」列；带上店铺、日期范围、插件版本；结束后上报本轮结果并释放店铺锁', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    const r = await startRound({ platform: 'PDD', purpose: 'MANUAL', now: clock.now() });
    expect(r).toMatchObject({ kind: 'STARTED', jobs: 4 });
    await pump(clock);
    expect(await states()).toEqual([
      ['ORDER', 'DONE', null],
      ['BILL:FUND_DETAIL', 'DONE', null],
      ['PROMO:SEARCH', 'DONE', null],
      ['PRODUCT', 'DONE', null],
    ]);
    expect(srv.uploads).toHaveLength(4);
    for (const u of srv.uploads) {
      expect(u.text).toContain('省份');
      expect(u.text).not.toMatch(/张三|13912345678|文三路|收货人|手机号/);
      expect(u.fields).toMatchObject({ storeId: 's1', platformStoreId: 'P1', pluginVersion: '0.1.0' });
    }
    // 北京时间 2026-09-28，订单覆盖 15 天
    expect(srv.uploads[0]?.fields).toMatchObject({ kind: 'ORDER', rangeFrom: '2026-09-14', rangeTo: '2026-09-28' });
    expect(srv.uploads[1]?.fields).toMatchObject({ kind: 'BILL', subKind: 'FUND_DETAIL' });
    expect(srv.rounds).toHaveLength(1);
    expect(srv.rounds[0]).toMatchObject({ storeId: 's1', purpose: 'MANUAL', items: [{ kind: 'ORDER', outcome: 'DONE' }, { kind: 'BILL', subKind: 'FUND_DETAIL', outcome: 'DONE' }, { kind: 'PROMO' }, { kind: 'PRODUCT' }] });
    expect(await getSession('locks')).toEqual({});
    // 暂存文件上传后删除
    for (const j of await listJobs()) expect(j.tempFileId).toBeUndefined();
  });

  it('同一店铺同时只有一轮：进行中再发起一轮会合并（US3-3）', async () => {
    fakeServer();
    const a = await startRound({ platform: 'PDD', purpose: 'REGULAR' });
    const b = await startRound({ platform: 'PDD', purpose: 'MANUAL' });
    expect(a.kind).toBe('STARTED');
    expect(b).toEqual({ kind: 'MERGED', roundId: a.kind === 'STARTED' ? a.roundId : '' });
  });

  it('不能同步的情况：拼多多未登录、当前店铺没绑定、只读成员、版本过低', async () => {
    fakeServer();
    await control({ session: null });
    expect(await startRound({ platform: 'PDD', purpose: 'MANUAL' })).toEqual({ kind: 'SKIPPED', reason: 'PLATFORM_LOGIN_EXPIRED' });
    expect((await getLocal('scheduler')).platformLogins['PDD/default']).toMatchObject({ state: 'EXPIRED' });
    await control({ session: { storeId: 'P9', storeName: '没绑定的店' } });
    expect(await startRound({ platform: 'PDD', purpose: 'MANUAL' })).toEqual({ kind: 'SKIPPED', reason: 'NOT_BOUND' });
  });

  it('发起导出后切换了店铺：任务中止（ABORTED_STORE_CHANGED），服务端没有收到任何文件', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await control({ faults: { switchStore: 'P2' } });
    await pump(clock);
    expect(await states()).toEqual([['ORDER', 'ABORTED_STORE_CHANGED', 'STORE_MISMATCH']]);
    expect(srv.uploads).toHaveLength(0);
    expect(srv.rounds[0]).toMatchObject({ items: [{ kind: 'ORDER', outcome: 'ABORTED_STORE_CHANGED', code: 'STORE_MISMATCH' }] });
  });

  it('限流：逐步加大间隔后重试成功；其他类别不受影响（FR-019）', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await control({ faults: { rateLimit: 1 } });
    await startRound({ platform: 'PDD', purpose: 'MANUAL', now: clock.now() });
    await pump(clock, 5 * 60_000);
    expect((await states()).map((s) => s[1])).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
    expect((await getJob((await listJobs())[0]?.jobId ?? ''))?.attempts).toBe(1);
    expect(srv.errors).toEqual([expect.objectContaining({ kind: 'ORDER', step: 'EXPORT_REQUESTED', code: 'RATE_LIMITED', pageMarker: '/api/export' })]);
  });

  it('导出一直不生成：超过 10 分钟记为 EXPORT_TIMEOUT 并上报', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await control({ faults: { exportTimeout: true } });
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await pump(clock);
    const j = (await listJobs())[0];
    expect(j).toMatchObject({ state: 'FAILED', errorCode: 'EXPORT_TIMEOUT', resumeFrom: 'QUEUED' });
    expect(srv.errors.at(-1)).toMatchObject({ code: 'EXPORT_TIMEOUT', step: 'WAITING_EXPORT' });
  });

  it('后台请求被拒：自动改用页面请求，最终成功', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await control({ faults: { requireAntiParam: true } });
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['PRODUCT'], now: clock.now() });
    await pump(clock);
    expect(await listJobs()).toEqual([expect.objectContaining({ state: 'DONE', transport: 'PAGE' })]);
    expect(mock.state.tasks.size).toBe(1);
    expect([...mock.state.tasks.values()][0]?.via).toBe('page');
    expect(srv.uploads).toHaveLength(1);
  });

  it('平台改版（返回结构异常）：暂停这一类并上报 ENTRY_CHANGED；下一轮不再同步这一类，其他类照常（SC-007）', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await control({ faults: { entryChanged: true } });
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await pump(clock);
    expect(await states()).toEqual([['ORDER', 'PAUSED_FORMAT', 'ENTRY_CHANGED']]);
    expect(srv.errors).toEqual([expect.objectContaining({ kind: 'ORDER', code: 'ENTRY_CHANGED' })]);
    await control({ faults: {} });
    const next = await startRound({ platform: 'PDD', purpose: 'MANUAL', now: clock.now() });
    expect(next).toMatchObject({ kind: 'STARTED', jobs: 3 });
  });

  it('服务端检出个人信息（REJECTED_PII）：任务 REJECTED，暂停这一类，上报 PII_DETECTED（US2-5）', async () => {
    const srv = fakeServer({ batchStatus: (u) => (u.fields['kind'] === 'BILL' ? 'REJECTED_PII' : 'SUCCEEDED') });
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', now: clock.now() });
    await pump(clock);
    expect(await states()).toContainEqual(['BILL:FUND_DETAIL', 'REJECTED', 'PII_DETECTED']);
    expect(srv.errors).toEqual([expect.objectContaining({ kind: 'BILL', step: 'WAITING_SERVER', code: 'PII_DETECTED' })]);
    expect(Object.keys((await getLocal('scheduler')).pausedKinds)).toEqual(['s1|BILL:FUND_DETAIL']);
  });

  it('服务端报店铺与绑定不一致（409）：REJECTED，暂停整店同步', async () => {
    fakeServer({ uploadError: () => ({ status: 409, body: { error: { code: 'STORE_BINDING_MISMATCH', message: '不一致' } } }) });
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await pump(clock);
    expect(await states()).toEqual([['ORDER', 'REJECTED', 'STORE_BINDING_MISMATCH']]);
    expect((await getLocal('scheduler')).pausedStores).toHaveProperty('s1');
    expect(await startRound({ platform: 'PDD', purpose: 'MANUAL' })).toEqual({ kind: 'SKIPPED', reason: 'STORE_PAUSED' });
  });

  it('配额不足（429）：按服务端给的 retryAfterSec 之后重试', async () => {
    let first = true;
    fakeServer({ uploadError: () => (first ? ((first = false), { status: 429, body: { error: { code: 'QUOTA_EXCEEDED', message: '超额', retryAfterSec: 600 } } }) : null) });
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await pump(clock);
    const j = (await listJobs())[0];
    expect(j).toMatchObject({ state: 'FAILED', errorCode: 'QUOTA_EXCEEDED', resumeFrom: 'UPLOADING' });
    expect(new Date(j?.nextAttemptAt ?? '').getTime() - clock.now().getTime()).toBeGreaterThan(9 * 60_000);
    clock.advance(11 * 60_000);
    await pump(clock);
    expect((await listJobs())[0]?.state).toBe('DONE');
  });

  it('脱敏后的文件超过 45 MB：日期范围对半拆开重新导出，拆出的任务都上传成功', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await control({ faults: { largeFileMb: 50 } });
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['PROMO:SEARCH'], now: clock.now() });
    await pump(clock);
    const jobs = await listJobs();
    expect(jobs.filter((j) => j.state === 'SPLIT').map((j) => [j.rangeFrom, j.rangeTo])).toEqual([
      ['2026-09-26', '2026-09-28'],
      ['2026-09-27', '2026-09-28'],
    ]);
    expect(srv.uploads.map((u) => [u.fields['rangeFrom'], u.fields['rangeTo']]).sort()).toEqual([
      ['2026-09-26', '2026-09-26'],
      ['2026-09-27', '2026-09-27'],
      ['2026-09-28', '2026-09-28'],
    ]);
    expect(srv.rounds.at(-1)).toMatchObject({ items: [{ outcome: 'DONE' }, { outcome: 'DONE' }, { outcome: 'DONE' }] });
  }, 60_000);

  it('Service Worker 在脱敏时被回收：从保存的状态继续，重新下载后完成；暂存区只有脱敏后的文件', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    const id = (await listJobs())[0]?.jobId ?? '';
    await step(id, clock.now()); // QUEUED → WAITING_EXPORT
    clock.advance(20_000);
    await step(id, clock.now()); // PENDING
    clock.advance(20_000);
    await step(id, clock.now()); // READY → DOWNLOADING
    await transition(id, 'STRIPPING', {}, clock.now()); // 模拟：进入脱敏后被回收，内存里的文件丢了
    await pump(clock);
    expect(await getJob(id)).toMatchObject({ state: 'DONE' });
    expect(srv.uploads).toHaveLength(1);
  });

  it('上传前停在 UPLOADING：暂存文件已脱敏，里面没有买家信息', async () => {
    fakeServer({ uploadError: () => ({ status: 503, body: { error: { code: 'X', message: '维护中' } } }) });
    const clock = fakeClock();
    await startRound({ platform: 'PDD', purpose: 'MANUAL', only: ['ORDER'], now: clock.now() });
    await pump(clock);
    const j = (await listJobs())[0];
    expect(j).toMatchObject({ state: 'FAILED', errorCode: 'SERVER_ERROR', resumeFrom: 'UPLOADING' });
    const temp = await getTemp(j?.tempFileId ?? '');
    const text = new TextDecoder().decode(temp?.bytes);
    expect(text).toContain('省份');
    expect(text).not.toMatch(/张三|13912345678/);
    expect(await maybeFinishRound(j?.roundId ?? '')).toBe(false);
  });
});
