import { randomUUID } from 'node:crypto';
import { MOCK_WECOM_URL } from '../env.js';
import { authState, expect, test } from '../fixtures.js';

/** 007 T052：管理员配置 Webhook（mock 企业微信）→ 发送测试消息；体检报告推到群里；只读成员看不到修改按钮 */
interface Received {
  key: string;
  body: { msgtype: string; markdown?: { content: string } };
}
const received = async (key: string): Promise<Received[]> => ((await (await fetch(`${MOCK_WECOM_URL}/_received`)).json()) as Received[]).filter((r) => r.key === key);

test.describe('企业微信推送（007 US2）', () => {
  // 只读成员的用例查看所有者保存的配置
  test.describe.configure({ mode: 'serial' });
  const key = randomUUID();

  test.describe('所有者', () => {
    test.use({ storageState: authState('ownerA') });

    test('保存后只显示脱敏地址；测试消息到达 mock 群；手动体检完成后推送报告摘要', async ({ page }) => {
      await page.goto('/settings/push');
      await expect(page.getByText('未配置')).toBeVisible();
      await page.getByPlaceholder(/qyapi\.weixin\.qq\.com/).fill(`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key}`);
      await page.getByRole('button', { name: '保存' }).click();
      await expect(page.getByText('已保存')).toBeVisible();
      await expect(page.getByText(`已配置：`)).toContainText(`${key.slice(0, 4)}****${key.slice(-4)}`);
      // 页面上不出现完整的 Webhook
      expect(await page.content()).not.toContain(key);

      await page.getByRole('button', { name: '发送测试消息' }).click();
      await expect(page.getByText('测试消息已发送，请到群里查看')).toBeVisible();
      await expect.poll(async () => (await received(key)).length).toBe(1);

      // 手动体检的报告摘要经 worker 推送（体检报告开关默认开启）
      const r = await page.request.post('/api/diagnosis/runs', { data: { storeIds: 'all', days: 7 }, headers: { origin: new URL(page.url()).origin } });
      expect(r.status()).toBe(202);
      await expect
        .poll(async () => (await received(key)).map((m) => m.body.markdown?.content ?? '').find((c) => c.startsWith('**AI 体检：')), { timeout: 60_000 })
        .toBeTruthy();
      const report = (await received(key)).find((m) => m.body.markdown?.content.startsWith('**AI 体检：'));
      expect(report?.body.markdown?.content).toContain('店铺1、店铺2、店铺3');
      expect(report?.body.markdown?.content).toContain('/diagnosis/');
    });
  });

  test.describe('只读成员', () => {
    test.use({ storageState: authState('viewerA') });

    test('只能查看：没有保存、发送测试消息、删除按钮，开关不可修改', async ({ page }) => {
      await page.goto('/settings/push');
      await expect(page.getByText('已配置：')).toBeVisible();
      await expect(page.getByRole('button', { name: /保存|发送测试消息|删除/ })).toHaveCount(0);
      await expect(page.getByPlaceholder(/qyapi\.weixin\.qq\.com/)).toHaveCount(0);
      const boxes = page.getByRole('checkbox');
      expect(await boxes.count()).toBeGreaterThan(0);
      for (const b of await boxes.all()) await expect(b).toBeDisabled();
    });
  });
});
