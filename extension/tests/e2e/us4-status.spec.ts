import { MOCK_PDD } from './env';
import { expect, mockPdd, test, type Ext } from './fixtures';
import { bound, clearBackfill, seller, states } from './helpers';

const badge = (ext: Ext) =>
  ext.sw.evaluate(async () => (globalThis as unknown as { chrome: { action: { getBadgeText(d: object): Promise<string> } } }).chrome.action.getBadgeText({}));

/** 002 T033：同步状态与登录过期提醒（US4） */
test.describe('US4 同步状态与提醒', () => {
  test('US4-1：每类报表显示上次同步时间和条数', async ({ ext }) => {
    await bound(ext, 'MOCK-T1', seller(2));
    await clearBackfill(ext);
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect.poll(() => states(ext, 'MANUAL'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
    await expect(popup.locator('.kind', { hasText: '订单' }).locator('.kind-state')).toHaveText(/✓ \d{2}-\d{2} \d{2}:\d{2} · \d+ 条/);
  });

  test('US4-2 / US4-3：拼多多登录过期 → 图标「!」、面板提醒去登录；登录恢复后提醒消失，5 分钟内补一次同步', async ({ ext }) => {
    await bound(ext, 'MOCK-T2', seller(2));
    await clearBackfill(ext);
    await mockPdd({ faults: { loginExpired: true } });
    await ext.fireAlarm('sync-regular');
    await expect.poll(() => badge(ext), { timeout: 30_000 }).toBe('!');
    const popup = await ext.popup();
    await expect(popup.getByTestId('alerts')).toContainText('拼多多后台登录已过期');
    await expect(popup.getByTestId('alerts').getByRole('link', { name: '去登录' })).toHaveAttribute('href', `${MOCK_PDD}/login`);

    await mockPdd({ faults: {} });
    await ext.fireAlarm('tick');
    await expect.poll(async () => (await ext.storage<{ platformLogins: Record<string, { state: string }> }>('scheduler')).platformLogins['PDD/default']?.state, { timeout: 30_000 }).toBe('OK');
    const next = await ext.sw.evaluate(async () => (await (globalThis as unknown as { chrome: { alarms: { get(n: string): Promise<{ scheduledTime: number } | undefined> } } }).chrome.alarms.get('sync-regular'))?.scheduledTime ?? 0);
    expect(next - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    await expect(popup.getByTestId('alerts')).toHaveCount(0);
  });

  test('服务端要求的最低版本高于当前版本：停止上传，提示升级（FR-022）', async ({ ext }) => {
    await bound(ext, 'MOCK-T3', seller(2));
    await clearBackfill(ext);
    const s = await ext.storage<Record<string, unknown>>('scheduler');
    await ext.setStorage({
      scheduler: { ...s, remoteConfig: { minVersion: '9.0.0', disabledKinds: [], intervals: { regularMinMinutes: 120, regularMaxMinutes: 240, promoMinutes: 60, realtimeMinutes: 15 } }, remoteConfigFetchedAt: new Date().toISOString() },
    });
    const popup = await ext.popup();
    await expect(popup.getByTestId('alerts')).toContainText('插件版本过低');
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect(popup.getByRole('status')).toContainText('插件版本过低');
    expect(await states(ext, 'MANUAL')).toEqual([]);
  });
});
