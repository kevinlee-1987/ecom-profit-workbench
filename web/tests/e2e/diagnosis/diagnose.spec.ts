import { authState, clearPrefs, expect, test } from '../fixtures.js';

/** 007 T052：从看板发起体检 → 看到进度 → 打开报告并展开一个数字（worker 真实执行；没有配置大模型密钥，报告由模板生成） */
test.describe('一键 AI 体检（007 US1）', () => {
  test.use({ storageState: authState('ownerA') });

  test('看板上点「一键体检」→ 进度 → 报告：总体判断、问题和建议；点数字标签展开原始数据；历史里能找到这次体检', async ({ page }) => {
    await clearPrefs(page);
    await page.goto('/dashboard/breakeven?stores=all');
    await page.getByRole('button', { name: '一键体检' }).click();
    await expect(page).toHaveURL(/\/diagnosis\/[0-9a-f-]{36}$/);
    const runId = page.url().split('/').at(-1) ?? '';

    // 进度或完成的报告（worker 很快时可能直接看到报告）
    await expect(page.getByText(/排队中…|正在准备数据…|正在生成报告…|统计期/).first()).toBeVisible();
    await expect(page.getByText('本报告由模板生成')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/^店铺1、店铺2、店铺3 · 统计期/)).toBeVisible();
    // 面单包材未设置按店合并为一条
    await expect(page.getByText('3 家店（店铺1、店铺2、店铺3）未设置面单、包材，利润偏高')).toHaveCount(1);
    await expect(page.getByText('搜索-保温杯主推').first()).toBeVisible();
    await expect(page.getByText('建议：').first()).toBeVisible();
    await expect(page.getByText('建议仅供参考，系统不会修改你在拼多多后台的任何设置。')).toBeVisible();

    const chip = page.locator('button.ring-blue-200').first();
    await expect(chip).toBeVisible();
    await chip.click();
    // 展开后显示「说明：数值」，与标签上的内容一致
    const label = (await chip.locator('span').textContent()) ?? '';
    await expect(page.locator('span.shadow', { hasText: `${label}：` })).toBeVisible();

    await page.goto('/diagnosis');
    const item = page.locator(`a[href="/diagnosis/${runId}"]`);
    await expect(item).toContainText('已完成');
    await expect(item).toContainText('模板生成');
  });
});
