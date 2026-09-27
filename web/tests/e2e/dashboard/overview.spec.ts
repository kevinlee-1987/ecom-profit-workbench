import type { Page } from '@playwright/test';
import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 006 T060 / quickstart 人工验证第 2 条：利润总览 */
const money = (s: string) => Number(s).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kpi = (page: Page, title: string) => page.locator('div.rounded-lg', { has: page.locator('p', { hasText: new RegExp(`^${title}`) }) }).locator('p').nth(1);

test.describe('利润总览（006 US2）', () => {
  test.use({ storageState: authState('ownerA') });

  test('近 30 天按日：主数字是综合利润，展开的预估、实际与 summary 接口一致；切换按周、按月合计不变；按结算日标明口径；差异表；导出 Excel', async ({ page, seed }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/overview?stores=all&preset=last30&granularity=day');
    const text = await page.locator('span', { hasText: / 至 / }).filter({ visible: true }).first().textContent();
    const [, from, to] = /(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})/.exec(text ?? '') ?? [];

    const res = await page.request.get(`/api/profit/summary?storeIds=${seed.a.stores.join(',')}&from=${from}&to=${to}`);
    expect(res.status()).toBe(200);
    const s = (await res.json()) as { totals: { income: string; combinedProfit: string; estimatedProfit: string; actualProfit: string } };
    await expect(kpi(page, '销售额')).toHaveText(money(s.totals.income));
    await expect(kpi(page, '综合利润')).toHaveText(money(s.totals.combinedProfit));

    await page.getByText('展开预估 / 实际').click();
    const detail = page.locator('details', { hasText: '展开预估 / 实际' });
    await expect(detail).toContainText(`预估利润 ${money(s.totals.estimatedProfit)}`);
    await expect(detail).toContainText(money(s.totals.actualProfit));

    const total = await kpi(page, '综合利润').textContent();
    for (const g of ['按周', '按月']) {
      await page.locator('select', { has: page.locator('option', { hasText: '按日' }) }).selectOption({ label: g });
      await expect(page).toHaveURL(new RegExp(`granularity=${g === '按周' ? 'week' : 'month'}`));
      await expect(kpi(page, '综合利润')).toHaveText(total ?? '');
    }

    await page.locator('select', { has: page.locator('option', { hasText: '按下单日' }) }).selectOption({ label: '按结算日' });
    await expect(page).toHaveURL(/basis=SETTLEMENT_DATE/);
    await expect(page.getByText('趋势（按结算日）')).toBeVisible();
    await expect(page.getByText('预估—实际差异', { exact: false }).first()).toBeVisible();

    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: '导出 Excel' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^利润总览_全部店铺_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx$/);
  });
});
