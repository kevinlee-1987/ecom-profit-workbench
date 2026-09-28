import { expect, launch, mockPdd, mockPddState, seed, test } from './fixtures';
import { bound, clearBackfill, jobs, seller, states } from './helpers';

/**
 * 002 T030：自动同步。服务端的远程配置不允许把间隔压到几分钟（最短 15 分钟），这里直接让闹钟马上触发；
 * 间隔的随机性、错过闹钟只执行一次由 scheduler.test.ts 覆盖。
 */
test.describe('US3 自动同步', () => {
  test('日常同步闹钟：静默同步四类报表，并安排 2–4 小时后的下一次', async ({ ext }) => {
    await bound(ext, 'MOCK-R1', seller(1));
    await clearBackfill(ext);
    const before = Date.now();
    await ext.fireAlarm('sync-regular');
    await expect.poll(() => states(ext, 'REGULAR'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
    const next = await ext.sw.evaluate(async () => (await (globalThis as unknown as { chrome: { alarms: { get(n: string): Promise<{ scheduledTime: number } | undefined> } } }).chrome.alarms.get('sync-regular'))?.scheduledTime ?? 0);
    expect(next - before).toBeGreaterThanOrEqual(115 * 60_000);
    expect(next - before).toBeLessThanOrEqual(245 * 60_000);
  });

  test('推广闹钟只同步推广报表；实时推广闹钟把今日花费发给服务端', async ({ ext }) => {
    await bound(ext, 'MOCK-R2', seller(1));
    await clearBackfill(ext);
    await ext.fireAlarm('sync-promo');
    await expect.poll(() => states(ext, 'PROMO_HOURLY'), { timeout: 120_000 }).toEqual(['DONE']);
    const before = Date.now();
    await ext.fireAlarm('promo-realtime');
    await expect.poll(async () => new Date((await ext.storage<{ lastRealtimeAt: string | null }>('scheduler')).lastRealtimeAt ?? 0).getTime(), { timeout: 30_000 }).toBeGreaterThanOrEqual(before);
  });

  test('拼多多登录过期期间不发起任何导出，面板提醒去登录', async ({ ext }) => {
    await bound(ext, 'MOCK-R3', seller(1));
    await clearBackfill(ext);
    const tasks = (await mockPddState()).tasks.length;
    await mockPdd({ faults: { loginExpired: true } });
    await ext.fireAlarm('sync-regular');
    // 009：登录状态按「平台/登录范围」记录
    await expect.poll(async () => (await ext.storage<{ platformLogins: Record<string, { state: string }> }>('scheduler')).platformLogins['PDD/default']?.state, { timeout: 30_000 }).toBe('EXPIRED');
    expect((await mockPddState()).tasks.length).toBe(tasks);
    const popup = await ext.popup();
    await expect(popup.getByTestId('need-platform-login')).toBeVisible();
  });

  test('两个浏览器环境分别登录不同的店铺：各自只同步自己的店，不串店（US3-4）', async ({ ext }) => {
    const s = seed();
    await bound(ext, 'MOCK-R4', seller(1));
    await clearBackfill(ext);
    const other = await launch();
    try {
      await bound(other, 'MOCK-R5', s.other.sid);
      await clearBackfill(other);
      await ext.fireAlarm('sync-regular');
      await other.fireAlarm('sync-regular');
      await expect.poll(() => states(ext, 'REGULAR'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
      await expect.poll(() => states(other, 'REGULAR'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
      // 每个浏览器的同步任务都只属于自己登录的那家店
      const storeOf = async (e: typeof ext, p: string) => (await e.storage<Array<{ storeId: string; platformStoreId: string }>>('bindings')).find((x) => x.platformStoreId === p)?.storeId;
      const idA = await storeOf(ext, 'MOCK-R4');
      const idB = await storeOf(other, 'MOCK-R5');
      expect(new Set((await jobs(ext, 'REGULAR')).map((j) => j.storeId))).toEqual(new Set([idA]));
      expect(new Set((await jobs(other, 'REGULAR')).map((j) => j.storeId))).toEqual(new Set([idB]));
      // 模拟后台按登录的店铺记录导出请求：两个店铺各自的导出都来自各自的浏览器
      const tasks = (await mockPddState()).tasks;
      expect(tasks.filter((t) => t.storeId === 'MOCK-R4').length).toBeGreaterThanOrEqual(4);
      expect(tasks.filter((t) => t.storeId === 'MOCK-R5').length).toBeGreaterThanOrEqual(4);
    } finally {
      await other.close();
    }
  });
});
