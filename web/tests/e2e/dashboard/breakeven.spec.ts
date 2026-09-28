import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 006 T060 / quickstart 人工验证第 1 条：保本 ROI 看板 */
test.describe('保本 ROI（006 US1）', () => {
  test.use({ storageState: authState('ownerA') });

  test('首页即保本 ROI；示例亏钱计划的数字与建议；今日实时小字；切换 30 天数值变化；没有任何修改出价、暂停计划的按钮', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard\/breakeven/);

    const card = page.locator('.border-red-200', { hasText: '搜索-保温杯主推' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('实际 ROI 3.00');
    await expect(card).toContainText('保本 ROI 4.00');
    await expect(card).toContainText('250.00');
    await expect(card).toContainText('每 100 元花费亏 25.00');
    await expect(card).toContainText('建议将目标 ROI 调至不低于 4.00');
    await expect(card).toContainText('今日实时');
    await expect(card).toContainText('不计入利润');
    // 盈利的计划不在亏钱计划里
    await expect(page.locator('.border-red-200', { hasText: '场景-雨伞' })).toHaveCount(0);

    await page.getByRole('button', { name: '30 天' }).click();
    await expect(page).toHaveURL(/window=30/);
    await expect(card).toContainText('实际 ROI 3.50');
    await expect(card).toContainText('500.00');

    // 只读：页面上没有改出价、暂停、调整计划的入口（FR-005）
    await expect(page.getByRole('button', { name: /出价|暂停|启用|调整|修改/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /出价|暂停|启用|调整|修改/ })).toHaveCount(0);
  });
});

/**
 * e2e 跑在 next dev 上：开发版 React 渲染 40 张卡片 + 120 行表格要 2–3 秒，不能代表生产。
 * 这里只防止明显退化（默认 6 秒，可用 E2E_FIRST_SCREEN_BUDGET_MS 调整）；生产构建的实测见 006 tasks T060（首字节 0.06–0.12 秒）。
 */
const BUDGET_MS = Number(process.env.E2E_FIRST_SCREEN_BUDGET_MS ?? 6_000);

test.describe('保本 ROI 首屏耗时（006 T060，20 家店）', () => {
  test.use({ storageState: authState('ownerC') });

  test('从导航到亏钱计划可见不超过预算（开发模式）', async ({ page }) => {
    await clearPrefs(page);
    // 第一次访问包含 next dev 的按需编译，不计时
    await page.goto('/dashboard/breakeven?stores=all&window=7');
    await expect(page.locator('.border-red-200').first()).toBeVisible();

    const t0 = Date.now();
    await page.goto('/dashboard/breakeven?stores=all&window=7');
    await expect(page.locator('.border-red-200').first()).toBeVisible();
    const ms = Date.now() - t0;
    console.log(`dashboard.breakeven.first-screen 20 stores ${ms}ms`);
    await expect(page.locator('.border-red-200')).toHaveCount(40); // 20 店 × 每店 2 个亏钱计划
    expect(ms).toBeLessThanOrEqual(BUDGET_MS);
  });
});

test.describe('手机视口截图 @mobile', () => {
  test.use({ storageState: authState('ownerA') });

  test('保本 ROI 和利润总览 @mobile', async ({ page }, info) => {
    await clearPrefs(page);
    await page.goto('/dashboard/breakeven');
    await expect(page.locator('.border-red-200', { hasText: '搜索-保温杯主推' })).toBeVisible();
    // 窄屏时筛选栏折叠
    await expect(page.getByRole('button', { name: /筛选/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath('breakeven-mobile.png'), fullPage: true });
    await info.attach('breakeven-mobile', { path: info.outputPath('breakeven-mobile.png'), contentType: 'image/png' });

    await page.goto('/dashboard/overview');
    await expect(page.getByText('综合利润').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('overview-mobile.png'), fullPage: true });
    await info.attach('overview-mobile', { path: info.outputPath('overview-mobile.png'), contentType: 'image/png' });
    // 页面不出现横向滚动
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
