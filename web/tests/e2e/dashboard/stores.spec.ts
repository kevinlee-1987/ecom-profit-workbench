import type { Locator } from '@playwright/test';
import { authState, BASE, clearPrefs, expect, test } from '../fixtures.js';

/** 006 T060 / quickstart 人工验证第 5 条：多店汇总与店铺选择记忆 */
const amount = async (cell: Locator) => Number(((await cell.textContent()) ?? '').replaceAll(',', ''));

test.describe('多店汇总（006 US5）', () => {
  test.use({ storageState: authState('ownerA') });

  test('合计等于三家店之和，利润率按合计重新计算；店铺 3 标注已暂停同步', async ({ page, seed }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/stores?stores=all&preset=last30');
    const rows = page.locator('section tbody tr');
    await expect(rows).toHaveCount(4);
    const storeRows = rows.filter({ hasNotText: '合计' });
    const total = rows.filter({ hasText: '合计' });
    for (const col of [1, 2]) {
      let sum = 0;
      for (let i = 0; i < 3; i++) sum += await amount(storeRows.nth(i).locator('td').nth(col));
      expect(await amount(total.locator('td').nth(col))).toBeCloseTo(sum, 2);
    }
    // 利润率 = 合计综合利润 ÷ 合计「计入利润的成交额」（006 data-model C6），与接口的合计一致，不是各店利润率的平均
    const text = (await page.locator('span', { hasText: / 至 / }).filter({ visible: true }).first().textContent()) ?? '';
    const [, from, to] = /(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})/.exec(text) ?? [];
    const res = await page.request.get(`/api/dashboard/stores-overview?storeIds=${seed.a.stores.join(',')}&from=${from}&to=${to}`);
    const { totals } = (await res.json()) as { totals: { margin: string } };
    await expect(total.locator('td').nth(3)).toHaveText(`${(Number(totals.margin) * 100).toFixed(1)}%`);
    await expect(storeRows.filter({ hasText: '店铺3' })).toContainText('已暂停');
    await expect(storeRows.filter({ hasText: '店铺1' })).toContainText('超过 24 小时');
  });

  test('切换看板后店铺选择保持；关闭浏览器再打开恢复上次的选择', async ({ page, browser }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/overview?stores=all&preset=last30');
    await page.getByRole('button', { name: /全部店铺 ▾/ }).click();
    // 只保留店铺2：依次取消店铺1、店铺3
    // 每次勾选都会带着新的筛选条件重新加载页面
    await page.getByRole('checkbox', { name: '店铺1' }).click();
    await expect(page.getByRole('button', { name: '2 家店 ▾' })).toBeVisible();
    await page.getByRole('button', { name: '2 家店 ▾' }).click();
    await page.getByRole('checkbox', { name: '店铺3' }).click();
    await expect(page.getByRole('button', { name: '店铺2 ▾' })).toBeVisible();

    await page.getByRole('link', { name: '保本 ROI', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/breakeven/);
    await expect(page.getByRole('button', { name: '店铺2 ▾' })).toBeVisible();

    // 新的浏览器上下文，只带上一次保存的 Cookie（sid、dash_pref），不带 URL 参数
    const state = await page.context().storageState();
    const again = await browser.newContext({ storageState: state, baseURL: BASE });
    const p2 = await again.newPage();
    await p2.goto('/dashboard/overview');
    await expect(p2.getByRole('button', { name: '店铺2 ▾' })).toBeVisible();
    await again.close();
  });
});
