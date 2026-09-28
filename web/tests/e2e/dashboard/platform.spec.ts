import type { Locator } from '@playwright/test';
import { authState, clearPrefs, expect, test } from '../fixtures.js';

/**
 * 009 T030：同一个租户在同一个看板里看拼多多、淘宝、天猫的店（租户 D：店铺依次为拼多多、淘宝、天猫）。
 * 平台切换的耗时门槛做法与保本 ROI 首屏用例相同：e2e 跑在 next dev 上，只防止明显退化（默认 6 秒，可用 E2E_PLATFORM_SWITCH_BUDGET_MS 调整）；
 * SC-006 的 2 秒按生产构建衡量。
 */
const BUDGET_MS = Number(process.env.E2E_PLATFORM_SWITCH_BUDGET_MS ?? 6_000);
const amount = async (cell: Locator) => Number(((await cell.textContent()) ?? '').replaceAll(',', ''));

test.describe('看板按平台筛选（009 US4）', () => {
  test.use({ storageState: authState('ownerD') });

  test('平台筛选后只统计这个平台的店，合计等于各店之和；店铺行和店铺选择器标出平台；切换在预算内完成', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/stores?stores=all&preset=last30');
    const rows = page.locator('section tbody tr');
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: '天猫旗舰店' })).toContainText('天猫');
    await expect(rows.filter({ hasText: '淘宝小店' })).toContainText('淘宝');

    // 店铺选择器里标出平台
    await page.getByRole('button', { name: /全部店铺/ }).first().click();
    await expect(page.locator('label', { hasText: '天猫旗舰店' })).toContainText('天猫');
    await page.keyboard.press('Escape');

    // 第一次切换包含 next dev 的按需编译，不计时
    await page.goto('/dashboard/stores?stores=all&preset=last30&platform=TAOBAO');
    await expect(rows).toHaveCount(3);
    await page.goto('/dashboard/stores?stores=all&preset=last30');
    await expect(rows).toHaveCount(4);

    const t0 = Date.now();
    await page.getByRole('combobox', { name: '平台' }).first().selectOption('TAOBAO');
    await expect(rows).toHaveCount(3);
    const ms = Date.now() - t0;
    console.log(`dashboard.platform-switch ${ms}ms`);
    expect(page.url()).toContain('platform=TAOBAO');
    await expect(rows.filter({ hasText: '拼多多' })).toHaveCount(0);

    const storeRows = rows.filter({ hasNotText: '合计' });
    const total = rows.filter({ hasText: '合计' });
    for (const col of [1, 2]) {
      let sum = 0;
      for (let i = 0; i < 2; i++) sum += await amount(storeRows.nth(i).locator('td').nth(col));
      expect(await amount(total.locator('td').nth(col))).toBeCloseTo(sum, 2);
    }
    expect(ms).toBeLessThanOrEqual(BUDGET_MS);
  });

  test('订单追溯显示两行订单，费用项按店铺的平台显示', async ({ page, seed }) => {
    await clearPrefs(page);
    const tmall = seed.d.stores[2] as string;
    await page.goto(`/dashboard/orders/${tmall}/E2E-TM-1?stores=${tmall}`);
    await expect(page.getByRole('heading', { name: /订单 E2E-TM-1/ })).toContainText('天猫');
    const lines = page.getByTestId('order-line');
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText('天猫保温杯');
    await expect(lines.nth(1)).toContainText('天猫杯套');
    await expect(lines.nth(0)).toContainText('技术服务费');
  });
});
