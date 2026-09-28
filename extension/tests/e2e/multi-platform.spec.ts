import type { Page } from '@playwright/test';
import { API, MOCK_TAOBAO } from './env';
import { expect, mockTaobao, test, type Ext } from './fixtures';
import { clearBackfill, jobs, seller, states } from './helpers';

/** 服务端视角的同步状态（每类报表最近一次的结果） */
async function serverStatus(sid: string, storeId: string): Promise<Array<{ kind: string; status: string }>> {
  const r = (await (await fetch(`${API}/api/ingest/status?storeId=${storeId}`, { headers: { cookie: `sid=${sid}` } })).json()) as { items?: Array<{ kind: string; lastResult: string }> };
  return (r.items ?? []).map((i) => ({ kind: i.kind, status: i.lastResult }));
}

const SID = () => seller(4);

/** 连接插件，登录指定的平台后台，在各自的卡片里绑定；返回面板 */
async function bindBoth(ext: Ext, stores: { pdd?: string; taobao?: { id: string; mall: 'tmall' | 'c2c' } }): Promise<Page> {
  await ext.loginWeb(SID());
  await ext.connect();
  if (stores.pdd) await ext.loginPdd(stores.pdd, `拼多多店 ${stores.pdd}`);
  if (stores.taobao) await ext.loginTaobao(stores.taobao.id, { name: `淘宝平台店 ${stores.taobao.id}`, mall: stores.taobao.mall });
  const popup = await ext.popup();
  for (const p of [stores.pdd ? 'PDD' : null, stores.taobao ? 'TAOBAO' : null]) {
    if (!p) continue;
    const card = popup.getByTestId(`platform-${p}`);
    await card.getByRole('button', { name: '绑定这家店' }).click();
    await expect(card.getByTestId('store-card')).toContainText('已绑定');
  }
  return popup;
}

/** 009 T024：同一个浏览器里同时同步拼多多和淘宝（US2） */
test.describe('多平台同步', () => {
  test('两个平台各绑定一家店（淘宝那家为天猫店）：天猫店显示回填进度；立即同步两个平台都成功，批次落在各自店铺名下', async ({ ext }) => {
    test.setTimeout(300_000);
    const popup = await bindBoth(ext, { pdd: 'MOCK-M1', taobao: { id: 'TB-M1', mall: 'tmall' } });
    const pdd = popup.getByTestId('platform-PDD');
    const tb = popup.getByTestId('platform-TAOBAO');
    await expect(tb.getByTestId('store-card')).toContainText('天猫');
    // 天猫店绑定后开始回填，卡片上显示进度（FR-016）
    await expect(tb.getByTestId('backfill')).toContainText('/90 天');

    const bindings = await ext.storage<Array<{ storeId: string; platform: string; shopType?: string; platformStoreId: string }>>('bindings');
    expect(bindings.map((b) => [b.platform, b.shopType ?? null, b.platformStoreId]).sort()).toEqual([
      ['PDD', null, 'MOCK-M1'],
      ['TAOBAO', 'TMALL', 'TB-M1'],
    ]);

    await clearBackfill(ext);
    await pdd.getByRole('button', { name: '立即同步' }).click();
    await tb.getByRole('button', { name: '立即同步' }).click();
    await expect.poll(async () => (await states(ext, 'MANUAL')).filter((s) => s === 'DONE').length, { timeout: 150_000 }).toBe(8);
    await expect(tb.locator('.kind', { hasText: '订单' }).locator('.kind-state')).toContainText('✓');

    // 服务端：两家店各自收到四类报表，没有检出买家信息（淘宝报表里打码的姓名和手机号在本地已去掉）
    for (const b of bindings) {
      const status = await serverStatus(SID(), b.storeId);
      expect(status.length).toBeGreaterThanOrEqual(4);
      for (const s of status) expect(s.status).not.toBe('REJECTED_PII');
    }
  });

  test('淘宝卖家中心登录过期：只有淘宝提醒去登录，拼多多照常同步', async ({ ext }) => {
    test.setTimeout(240_000);
    const popup = await bindBoth(ext, { pdd: 'MOCK-M2', taobao: { id: 'TB-M2', mall: 'c2c' } });
    await clearBackfill(ext);
    await mockTaobao({ faults: { sellerLoginExpired: true } });
    await ext.fireAlarm('sync-regular');
    await expect.poll(() => states(ext, 'REGULAR'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
    // 这一轮只有当前登录的拼多多店的任务（同一个卖家在前面的用例里绑过别的店）
    const pddStore = (await ext.storage<Array<{ storeId: string; platformStoreId: string }>>('bindings')).find((b) => b.platformStoreId === 'MOCK-M2')?.storeId;
    expect(new Set((await jobs(ext, 'REGULAR')).map((j) => j.storeId))).toEqual(new Set([pddStore]));

    const alerts = popup.getByTestId('alerts');
    await expect(alerts).toContainText('淘宝卖家中心登录已过期');
    await expect(alerts).not.toContainText('拼多多后台登录已过期');
    await expect(alerts.locator('li', { hasText: '淘宝卖家中心' }).getByRole('link', { name: '去登录' })).toHaveAttribute('href', `${MOCK_TAOBAO}/login`);
    // 淘宝卡片提示去登录，拼多多卡片照常
    await expect(popup.getByTestId('platform-TAOBAO').getByRole('link', { name: '去登录淘宝' })).toBeVisible();
    await expect(popup.getByTestId('platform-PDD').getByTestId('store-card')).toContainText('已绑定');
  });

  test('阿里妈妈登录过期：只有淘宝推广跳过，淘宝其他类别照常', async ({ ext }) => {
    test.setTimeout(240_000);
    const popup = await bindBoth(ext, { taobao: { id: 'TB-M3', mall: 'tmall' } });
    await clearBackfill(ext);
    await mockTaobao({ faults: { alimamaLoginExpired: true } });
    await popup.getByTestId('platform-TAOBAO').getByRole('button', { name: '立即同步' }).click();
    await expect.poll(() => states(ext, 'MANUAL'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE']);
    expect((await jobs(ext, 'MANUAL')).map((j) => j.kind).sort()).toEqual(['BILL', 'ORDER', 'PRODUCT']);
    const alerts = popup.getByTestId('alerts');
    await expect(alerts).toContainText('阿里妈妈登录已过期');
    // 同一个卖家在前面的用例里绑过拼多多店、这个浏览器没登录拼多多，所以也会有拼多多的提醒；这里只看阿里妈妈那条
    await expect(alerts.locator('li', { hasText: '阿里妈妈' }).getByRole('link', { name: '去登录' })).toHaveAttribute('href', `${MOCK_TAOBAO}/alimama/login`);
  });

  test('平台要求安全验证（RISK_CONTROL）：暂停并提示去后台验证；验证后点「重试」恢复', async ({ ext }) => {
    test.setTimeout(240_000);
    const popup = await bindBoth(ext, { taobao: { id: 'TB-M4', mall: 'c2c' } });
    await clearBackfill(ext);
    await mockTaobao({ faults: { riskControl: true } });
    const tb = popup.getByTestId('platform-TAOBAO');
    await tb.getByRole('button', { name: '立即同步' }).click();
    await expect.poll(() => states(ext, 'MANUAL'), { timeout: 120_000 }).toEqual(['PAUSED_FORMAT', 'PAUSED_FORMAT', 'PAUSED_FORMAT', 'PAUSED_FORMAT']);
    const alerts = popup.getByTestId('alerts');
    await expect(alerts).toContainText('手动完成验证');
    await expect(alerts.getByRole('link', { name: '去后台验证' }).first()).toHaveAttribute('href', /localhost:3298/);

    // 卖家在后台完成验证后点「重试」
    await mockTaobao({ faults: {} });
    await tb.locator('.kind', { hasText: '订单' }).getByRole('button', { name: '重试' }).click();
    await expect(tb.locator('.kind', { hasText: '订单' }).locator('.kind-state')).toContainText('✓', { timeout: 120_000 });
  });
});
