import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { getAdapter, unregisterAdapters } from '../../src/core/adapter';
import { listJobs } from '../../src/core/jobs';
import { kindKey, pauseKind } from '../../src/core/pauses';
import { buildStatus } from '../../src/core/status';
import { pump, startRounds } from '../../src/core/sync-runner';
import { getLocal, getSession, setLocal } from '../../src/storage/local';
import { DEFAULT_REMOTE_CONFIG } from '../../src/storage/types';
import { startMockPdd } from '../mock-pdd/server';
import { startMockTaobao } from '../mock-taobao/server';
import { controlTaobao, fakeClock, fakeServer, loggedInAndBound, useMockAdapter, useMockTaobaoAdapter } from './engine-helpers';

let pdd: Awaited<ReturnType<typeof startMockPdd>>;
let tb: Awaited<ReturnType<typeof startMockTaobao>>;
beforeAll(async () => {
  pdd = await startMockPdd(3299);
  tb = await startMockTaobao(3298);
});
afterAll(async () => {
  await pdd.close();
  await tb.close();
});

/** 拼多多店 s1（P1）和天猫店 s2（T1）都已绑定，两个后台都登录着 */
beforeEach(async () => {
  unregisterAdapters();
  useMockAdapter();
  useMockTaobaoAdapter();
  await loggedInAndBound();
  await setLocal('bindings', [
    { storeId: 's1', platform: 'PDD', platformStoreId: 'P1', storeName: '模拟店铺 A', syncEnabled: true },
    { storeId: 's2', platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: 'T1', storeName: '天猫店', syncEnabled: true },
  ]);
  await controlTaobao({ reset: true, session: { storeId: 'T1', storeName: '天猫店', mall: 'tmall' } });
});

const kindsOf = async (storeId: string) => (await listJobs((j) => j.storeId === storeId)).map((j) => j.kind + (j.subKind ? `:${j.subKind}` : ''));
const resultOf = (rs: Awaited<ReturnType<typeof startRounds>>, p: string) => rs.find((r) => r.platform === p)?.result;

/** 009 T018：同一个浏览器里同时采集拼多多和淘宝 */
describe('多平台同步', () => {
  it('两个平台各自识别店铺、各自发起一轮；淘宝的报表在本地去掉买家信息，上传时带上平台', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    const rs = await startRounds({ purpose: 'MANUAL', now: clock.now() });
    expect(resultOf(rs, 'PDD')).toMatchObject({ kind: 'STARTED', jobs: 4 });
    expect(resultOf(rs, 'TAOBAO')).toMatchObject({ kind: 'STARTED', jobs: 4 });
    // 两家店各有一把店铺锁，互不影响
    expect(Object.keys(await getSession('locks')).sort()).toEqual(['s1', 's2']);
    expect(await getAdapter('TAOBAO')?.detectStore()).toEqual({ platformStoreId: 'T1', storeName: '天猫店', shopType: 'TMALL' });

    await pump(clock);
    expect((await listJobs()).every((j) => j.state === 'DONE')).toBe(true);
    const tbUploads = srv.uploads.filter((u) => u.fields['platform'] === 'TAOBAO');
    expect(tbUploads.map((u) => u.fields['kind']).sort()).toEqual(['BILL', 'ORDER', 'PRODUCT', 'PROMO']);
    for (const u of tbUploads) {
      expect(u.fields).toMatchObject({ storeId: 's2', platformStoreId: 'T1' });
      expect(u.fields['subKind']).toBeUndefined();
      expect(u.text).toContain('省份');
      expect(u.text).not.toMatch(/张\*|139\*{4}5678|t\*\*1|文一西路|收货人姓名|联系手机|买家会员名/);
    }
    expect(srv.uploads.filter((u) => u.fields['platform'] === 'PDD')).toHaveLength(4);
    expect(await getSession('locks')).toEqual({});
  });

  it('淘宝卖家中心登录过期：只跳过淘宝，拼多多照常；提醒给出卖家中心的登录入口', async () => {
    fakeServer();
    await controlTaobao({ faults: { sellerLoginExpired: true } });
    const rs = await startRounds({ purpose: 'MANUAL' });
    expect(resultOf(rs, 'PDD')?.kind).toBe('STARTED');
    expect(resultOf(rs, 'TAOBAO')).toEqual({ kind: 'SKIPPED', reason: 'PLATFORM_LOGIN_EXPIRED' });
    const s = await getLocal('scheduler');
    expect(s.platformLogins['TAOBAO/seller']?.state).toBe('EXPIRED');
    expect(s.platformLogins['PDD/default']?.state).toBe('OK');
    const tbStatus = await buildStatus(getAdapter('TAOBAO') ?? never(), null);
    expect(tbStatus.alerts).toEqual([expect.objectContaining({ kind: 'LOGIN_EXPIRED', message: expect.stringContaining('淘宝卖家中心登录已过期'), loginUrl: 'http://localhost:3298/login' })]);
    // 拼多多的状态里没有淘宝的提醒
    expect((await buildStatus(getAdapter('PDD') ?? never(), 's1')).alerts).toEqual([]);
  });

  it('阿里妈妈登录过期：只跳过淘宝推广，淘宝其他类别和拼多多照常', async () => {
    fakeServer();
    await controlTaobao({ faults: { alimamaLoginExpired: true } });
    const rs = await startRounds({ purpose: 'MANUAL' });
    expect(resultOf(rs, 'TAOBAO')).toMatchObject({ kind: 'STARTED', jobs: 3 });
    expect(await kindsOf('s2')).toEqual(['ORDER', 'BILL', 'PRODUCT']);
    expect(await kindsOf('s1')).toContain('PROMO:SEARCH');
    expect((await getLocal('scheduler')).platformLogins['TAOBAO/alimama']?.state).toBe('EXPIRED');
    const alerts = (await buildStatus(getAdapter('TAOBAO') ?? never(), 's2')).alerts;
    expect(alerts).toEqual([expect.objectContaining({ kind: 'LOGIN_EXPIRED', message: expect.stringContaining('阿里妈妈登录已过期'), loginUrl: 'http://localhost:3298/alimama/login' })]);
  });

  it('淘宝某类暂停：拼多多同名类别照常', async () => {
    fakeServer();
    await pauseKind('TAOBAO', 's2', 'ORDER', undefined, 'SELF_CHECK_FAILED:HEADER_NOT_FOUND');
    await startRounds({ purpose: 'MANUAL' });
    expect(await kindsOf('s2')).not.toContain('ORDER');
    expect(await kindsOf('s1')).toContain('ORDER');
  });

  it('远程停用：TAOBAO/PROMO 只停淘宝推广；PROMO 两个平台都停', async () => {
    fakeServer({ config: { ...DEFAULT_REMOTE_CONFIG, disabledKinds: ['TAOBAO/PROMO'] } });
    await startRounds({ purpose: 'MANUAL' });
    expect(await kindsOf('s2')).not.toContain('PROMO');
    expect(await kindsOf('s1')).toContain('PROMO:SEARCH');

    await setLocal('jobs', {});
    await browser.storage.session.set({ locks: {} });
    await setLocal('scheduler', { ...(await getLocal('scheduler')), remoteConfigFetchedAt: null });
    fakeServer({ config: { ...DEFAULT_REMOTE_CONFIG, disabledKinds: ['PROMO'] } });
    await startRounds({ purpose: 'MANUAL' });
    expect(await kindsOf('s2')).not.toContain('PROMO');
    expect(await kindsOf('s1')).not.toContain('PROMO:SEARCH');
  });

  it('RISK_CONTROL：这一类暂停，提醒去后台手动验证并附上入口，上报错误；拼多多照常', async () => {
    const srv = fakeServer();
    const clock = fakeClock();
    await controlTaobao({ faults: { riskControl: true } });
    await startRounds({ purpose: 'MANUAL', now: clock.now() });
    await pump(clock);
    const tbJobs = await listJobs((j) => j.storeId === 's2');
    expect(tbJobs.map((j) => [j.state, j.errorCode])).toEqual(tbJobs.map(() => ['PAUSED_FORMAT', 'RISK_CONTROL']));
    expect((await listJobs((j) => j.storeId === 's1')).every((j) => j.state === 'DONE')).toBe(true);
    expect((await getLocal('scheduler')).pausedKinds[kindKey('s2', 'PROMO')]?.code).toBe('RISK_CONTROL');
    expect(srv.errors.filter((e) => e['code'] === 'RISK_CONTROL').every((e) => e['platform'] === 'TAOBAO')).toBe(true);
    expect(srv.errors.some((e) => e['code'] === 'RISK_CONTROL')).toBe(true);

    const alerts = (await buildStatus(getAdapter('TAOBAO') ?? never(), 's2')).alerts;
    expect(alerts.find((a) => a.retryKey === 'PROMO')).toMatchObject({ kind: 'KIND_PAUSED', message: expect.stringContaining('手动完成验证'), linkText: '去后台验证', loginUrl: 'http://localhost:3298/alimama/login' });
    expect(alerts.find((a) => a.retryKey === 'ORDER')).toMatchObject({ loginUrl: 'http://localhost:3298/login' });
  });

  it('旧版本存下的数据：platformLogin 单值、pendingRound 单值、没有 platform 的任务，读取时按拼多多补齐', async () => {
    await browser.storage.local.set({
      scheduler: { ...(await getLocal('scheduler')), platformLogin: { state: 'EXPIRED', loginUrl: 'http://localhost:3299/login', checkedAt: '2026-09-28T00:00:00Z' }, pendingRound: { storeId: 's1', purpose: 'MANUAL' }, platformLogins: undefined, pendingRounds: undefined },
      jobs: { j1: { jobId: 'j1', roundId: 'r', storeId: 's1', platformStoreId: 'P1', kind: 'ORDER', purpose: 'MANUAL', rangeFrom: '2026-09-01', rangeTo: '2026-09-01', state: 'DONE', transport: 'BACKGROUND', attempts: 0, nextAttemptAt: '', createdAt: '', updatedAt: '' } },
      bindings: [{ storeId: 's1', platformStoreId: 'P1', storeName: '旧店', syncEnabled: true }],
    });
    const s = await getLocal('scheduler');
    expect(s.platformLogins).toEqual({ 'PDD/default': { state: 'EXPIRED', loginUrl: 'http://localhost:3299/login', checkedAt: '2026-09-28T00:00:00Z' } });
    expect(s.pendingRounds).toEqual({ s1: { platform: 'PDD', purpose: 'MANUAL' } });
    expect('platformLogin' in s || 'pendingRound' in s).toBe(false);
    expect((await getLocal('jobs'))['j1']?.platform).toBe('PDD');
    expect((await getLocal('bindings'))[0]?.platform).toBe('PDD');
  });
});

function never(): never {
  throw new Error('适配器没有注册');
}
