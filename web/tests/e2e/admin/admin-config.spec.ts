import type { Page } from '@playwright/test';
import { authState, expect, test } from '../fixtures.js';

/**
 * 008：运营后台的「模型配置」「套餐配置」页面主流程。
 * 不测试「测试连接」：那会真的访问外部地址。新增的模型在用例结束前删除，避免之后的体检用例去调用它。
 */
test.use({ storageState: authState('operator') });

/** 页面用 window.prompt 询问原因、window.confirm 二次确认：全部填入原因并确认 */
function answerDialogs(page: Page, reason: string): void {
  page.on('dialog', (d) => void (d.type() === 'prompt' ? d.accept(reason) : d.accept()));
}

test.describe('运营后台配置（008）', () => {
  test('模型配置：未保存时显示部署配置；新增后列表只显示脱敏密钥；删除最后一个模型需要确认', async ({ page }) => {
    answerDialogs(page, 'e2e 测试');
    await page.goto('/admin');
    await page.getByRole('button', { name: '模型配置' }).click();
    await expect(page.getByText('当前使用部署配置（环境变量）')).toBeVisible();

    await page.getByRole('button', { name: '新增模型' }).click();
    const form = page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: '新增模型' }) });
    await form.getByLabel('名称').fill('E2E 模型');
    await form.getByLabel('模型名').fill('e2e-chat');
    await form.getByLabel(/接口地址/).fill('https://api.example.com/v1');
    await form.getByLabel('密钥').fill('sk-e2e-0123456789abcd');
    await form.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('已保存，下一次体检开始使用')).toBeVisible();

    const row = page.locator('tbody tr', { hasText: 'E2E 模型' });
    await expect(row).toContainText('sk-e****abcd');
    await expect(row).toContainText('默认');
    await expect(page.getByText('当前使用部署配置（环境变量）')).toHaveCount(0);
    expect(await page.content()).not.toContain('sk-e2e-0123456789abcd');

    // 删除最后一个模型：服务端要求确认「体检将全部改用模板报告」，页面确认后重发
    await row.getByRole('button', { name: '删除' }).click();
    await expect(page.getByText('已删除')).toBeVisible();
    await expect(page.getByText('没有启用的模型，体检全部使用模板报告（不扣次数）。')).toBeVisible();
  });

  test('套餐配置：5 个套餐；修改免费版每月体检次数后保存，刷新仍是新值', async ({ page }) => {
    answerDialogs(page, 'e2e 调整额度');
    await page.goto('/admin');
    await page.getByRole('button', { name: '套餐配置' }).click();
    const cards = page.locator('div.rounded-lg', { hasText: '个租户使用中' });
    await expect(cards).toHaveCount(5);

    const free = cards.filter({ hasText: 'FREE' });
    const field = free.locator('div', { hasText: /^每月手动体检/ }).getByRole('textbox');
    await field.fill('4');
    await free.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('已保存，立即生效')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: '套餐配置' }).click();
    await expect(page.locator('div.rounded-lg', { hasText: '个租户使用中' }).filter({ hasText: 'FREE' }).locator('div', { hasText: /^每月手动体检/ }).getByRole('textbox')).toHaveValue('4');
  });
});
