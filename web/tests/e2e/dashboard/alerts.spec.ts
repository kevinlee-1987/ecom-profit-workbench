import type { Page } from '@playwright/test';
import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 006 / quickstart 人工验证第 3 条：提示区（同步超时、面单包材、成本覆盖率、重算中）与只读成员的入口 */
const panel = (page: Page) => page.locator('div.divide-y', { hasText: '超过 24 小时未同步' });

test.describe('提示区（006 US3）', () => {
  test.describe('所有者', () => {
    test.use({ storageState: authState('ownerA') });

    test('店铺 1 同时出现同步超时、面单包材未设置、成本覆盖率 90% 三条提示，都有处理入口；展开可看缺成本商品', async ({ page, seed }) => {
      await clearPrefs(page);
      await page.goto(`/dashboard/overview?stores=${seed.a.stores[0]}&preset=last30`);
      const p = panel(page);
      await expect(p).toContainText('店铺1 有数据超过 24 小时未同步');
      await expect(p).toContainText('面单、包材未设置，利润偏高');
      await expect(p.getByRole('link', { name: '去设置' })).toBeVisible();
      await expect(p).toContainText('成本覆盖率 90.0%');
      await expect(p.getByRole('link', { name: '去补录成本' })).toBeVisible();
      await p.getByText('成本覆盖率 90.0%').click();
      await expect(p).toContainText('保温杯');
    });

    test('店铺 2 正在重算：显示「重算中」提示，数值仍然显示', async ({ page, seed }) => {
      await clearPrefs(page);
      await page.goto(`/dashboard/overview?stores=${seed.a.stores[1]}&preset=last30`);
      await expect(page.getByText('店铺2 正在重算利润，当前显示的是重算前的结果')).toBeVisible();
      await expect(page.locator('div.rounded-lg', { has: page.locator('p', { hasText: /^综合利润/ }) }).locator('p').nth(1)).toHaveText(/\d/);
    });
  });

  test.describe('只读成员', () => {
    test.use({ storageState: authState('viewerA') });

    test('入口变为「请联系管理员」，没有去设置、去补录、去套餐页的链接', async ({ page, seed }) => {
      await clearPrefs(page);
      await page.goto(`/dashboard/overview?stores=all&preset=last30`);
      const p = panel(page);
      await expect(p).toContainText('请联系管理员设置');
      await expect(p).toContainText('请联系管理员补录');
      await expect(p.getByRole('link', { name: /去设置|去补录成本|去套餐页选择/ })).toHaveCount(0);
      expect(seed.a.stores.length).toBe(3);
    });
  });
});
