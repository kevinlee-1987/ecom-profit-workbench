import { authState, BASE, clearPrefs, expect, test } from '../fixtures.js';

/** 006 / quickstart 人工验证第 7、8 条：免费版可查看范围；跨租户与运营方访问 */
test.describe('免费版（FR-032）', () => {
  test.use({ storageState: authState('ownerB') });

  test('选近 30 天自动截取到近 7 天并提示升级；保本 ROI 的 14、30 天置灰', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/overview?preset=last30');
    await expect(page.getByText('当前套餐可查看最近 7 天的数据，升级后可查看更早数据')).toBeVisible();
    const range = (await page.locator('span', { hasText: / 至 / }).filter({ visible: true }).first().textContent()) ?? '';
    const [, from, to] = /(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})/.exec(range) ?? [];
    expect((Date.parse(to ?? '') - Date.parse(from ?? '')) / 86_400_000).toBeLessThanOrEqual(6);

    await page.goto('/dashboard/breakeven');
    await expect(page.getByRole('button', { name: '7 天' })).toBeEnabled();
    await expect(page.getByRole('button', { name: '14 天' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '30 天' })).toBeDisabled();
  });

  test('把 URL 里的店铺改成其他租户的店铺 → 店铺不存在或无权查看', async ({ page, seed }) => {
    await page.goto(`/dashboard/overview?stores=${seed.a.stores[0]}`);
    await expect(page.getByText('店铺不存在或无权查看')).toBeVisible();
    await expect(page.getByText('店铺1')).toHaveCount(0);
  });
});

test.describe('运营方会话（FR-027）', () => {
  test('只带运营方 Cookie 访问看板 → 跳转登录', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    await ctx.addCookies([{ name: 'op_sid', value: 'anything', domain: '127.0.0.1', path: '/' }]);
    const page = await ctx.newPage();
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
    await ctx.close();
  });
});
