import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 006 / quickstart 人工验证第 4 条：SKU 排行 → 商品 → SKU 汇总 → 订单 → 每项费用有来源和参数，状态历史完整 */
test.describe('SKU 利润排行与订单追溯（006 US4）', () => {
  test.use({ storageState: authState('ownerA') });

  test('按综合利润升序亏损商品在前并标红；进入商品看 SKU 汇总；打开订单看费用来源、参数和状态变化', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/products?stores=all&preset=last30&sort=combinedProfit&order=asc');
    const first = page.locator('section tbody tr').first();
    await expect(first).toContainText('雨伞');
    await expect(first).toContainText('亏损');
    // 页首跨页汇总
    const kpi = (title: string) => page.locator('div.rounded-lg', { has: page.locator('p', { hasText: new RegExp(`^${title}`) }) }).locator('p').nth(1);
    await expect(kpi('参与排行的商品')).toHaveText('4 个');
    await expect(kpi('亏损商品')).toHaveText('1 个');
    await expect(kpi('亏损合计')).toHaveText(/^-[\d,]+\.\d{2}$/);
    // 与行内利润率同一口径（分母为计入利润的成交额）
    await expect(page.locator('div.rounded-lg', { has: page.locator('p', { hasText: /^亏损合计/ }) })).toContainText('利润率 -20.0%');
    await expect(first).toContainText('-20.0%');

    await page.locator('section tbody tr', { hasText: '店铺1' }).getByRole('link', { name: '保温杯' }).click();
    await expect(page).toHaveURL(/\/dashboard\/products\/[^/]+\/P1/);
    await expect(page.getByText('红色 500ml')).toBeVisible();
    await expect(page.locator('section tbody tr', { hasText: '蓝色 350ml' })).toContainText('1 单缺成本');
    await expect(page.getByRole('link', { name: 'E2E-ORDER-3' })).toBeVisible();

    await page.getByRole('link', { name: 'E2E-ORDER-1' }).click();
    await expect(page.getByRole('heading', { name: '订单 E2E-ORDER-1' })).toBeVisible();
    const row = (name: string) => page.locator('section tbody tr', { has: page.locator('td', { hasText: new RegExp(`^${name}$`) }) });
    await expect(row('商品成本')).toContainText('-40.00');
    await expect(row('商品成本')).toContainText('成本表（成本匹配方式 按商家编码');
    await expect(row('技术服务费')).toContainText('费率 0.6%');
    await expect(row('技术服务费')).toContainText('默认值，待校准');
    await expect(row('技术服务费')).toContainText('实际：平台账单');
    await expect(row('利润')).toContainText('54.40'); // 预估 100-40-0.6-2-3
    const timeline = page.locator('ol');
    await expect(timeline).toContainText('首次计算');
    await expect(timeline).toContainText('账单对账');
    await expect(timeline).toContainText('待结算 → 已结算（实际）');

    await page.getByRole('link', { name: /← 返回 保温杯/ }).click();
    await expect(page).toHaveURL(/\/dashboard\/products\/[^/]+\/P1/);
  });
});
