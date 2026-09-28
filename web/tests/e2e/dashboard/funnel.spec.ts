import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 006 / quickstart 人工验证第 6 条：商品漏斗与利润同表 */
test.describe('商品漏斗（006 US6）', () => {
  test.use({ storageState: authState('ownerA') });

  test('示例商品显示访客、下单转化率、支付转化率；访客为 0 的商品转化率显示「—」；没有流量数据的商品标明暂无流量数据', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/funnel?stores=all&preset=last30');
    const row = (name: string) => page.locator('section tbody tr', { hasText: name });
    await expect(row('保温杯')).toContainText('1000');
    await expect(row('保温杯')).toContainText('6.0%');
    await expect(row('保温杯')).toContainText('5.0%');
    await expect(row('雨伞').locator('td').nth(7)).toHaveText('—'); // 下单转化率
    await expect(row('雨伞')).toContainText('亏损');
    await expect(row('T恤')).toContainText('暂无流量数据');
    await expect(page.getByRole('columnheader', { name: '流量与成交' })).toBeVisible();
  });
});
