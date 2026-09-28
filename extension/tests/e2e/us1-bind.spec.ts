import { API, EXTENSION_ID, MOCK_PDD } from './env';
import { expect, seed, test } from './fixtures';

/** 002 T016：登录插件 → 识别当前登录的拼多多店铺 → 绑定，或在确认后转移（US1-1 到 US1-4，T045） */
test.describe('US1 安装插件并绑定店铺', () => {
  test('US1-1：点「登录」打开连接页；连接后识别店铺并绑定，服务端能看到这家店', async ({ ext }) => {
    const s = seed();
    await ext.loginWeb(s.owner.sid);
    const popup = await ext.popup();
    const opened = ext.context.waitForEvent('page');
    await popup.getByRole('button', { name: '登录' }).click();
    expect((await opened).url()).toBe(`${API}/extension/connect?ext=${EXTENSION_ID}`);

    await ext.connect();
    await ext.loginPdd('MOCK-A1', '测试店铺一号');
    await popup.reload();
    const card = popup.getByTestId('store-card');
    await expect(card).toContainText('测试店铺一号');
    await expect(card).toContainText('MOCK-A1');
    await card.getByRole('button', { name: '绑定这家店' }).click();
    await expect(card).toContainText('已绑定');

    const stores = (await (await fetch(`${API}/api/stores`, { headers: { cookie: `sid=${s.owner.sid}` } })).json()) as { items: Array<{ platformStoreId: string; name: string; status: string }> };
    expect(stores.items).toContainEqual(expect.objectContaining({ platformStoreId: 'MOCK-A1', name: '测试店铺一号', status: 'ACTIVE' }));
    // 绑定后开始回填 90 天（US5）
    await expect(popup.getByTestId('backfill')).toContainText('/90 天');
  });

  test('US1-2：拼多多后台没有登录时不提供绑定，提示去登录', async ({ ext }) => {
    await ext.loginWeb(seed().owner.sid);
    await ext.connect();
    const popup = await ext.popup();
    await expect(popup.getByTestId('need-platform-login')).toBeVisible();
    await expect(popup.getByRole('link', { name: '去登录拼多多' })).toHaveAttribute('href', `${MOCK_PDD}/login`);
    await expect(popup.getByRole('button', { name: '绑定这家店' })).toHaveCount(0);
  });

  test('US1-3：店铺数达到套餐上限时提示升级', async ({ ext }) => {
    await ext.loginWeb(seed().free.sid);
    await ext.connect();
    await ext.loginPdd('MOCK-F2', '免费版第二家店');
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '绑定这家店' }).click();
    await expect(popup.getByRole('status')).toContainText('升级套餐');
    await expect(popup.getByTestId('store-card')).not.toContainText('已绑定');
  });

  test('US1-4：店铺已被其他账号绑定 → 确认后转移；7 天内原账号想转回时提示联系客服', async ({ ext }) => {
    const s = seed();
    await ext.loginWeb(s.owner.sid);
    await ext.connect();
    await ext.loginPdd('MOCK-TAKEN', '已被绑定的模拟店');
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '绑定这家店' }).click();
    const dialog = popup.getByRole('dialog', { name: '确认转移' });
    await expect(dialog).toContainText('原账号的历史数据不会转给你');
    await dialog.getByRole('button', { name: '确认转移' }).click();
    await expect(popup.getByTestId('store-card')).toContainText('已绑定');

    // 原账号重新连接插件，想转回来：冷却期内
    await ext.loginWeb(s.other.sid);
    await ext.connect();
    await popup.reload();
    // 冷却期内服务端在绑定时就直接拒绝，不会再出现转移确认
    await popup.getByRole('button', { name: '绑定这家店' }).click();
    await expect(popup.getByRole('status')).toContainText('7 天内已经转移过');
    await expect(popup.getByRole('dialog', { name: '确认转移' })).toHaveCount(0);
  });

  test('只读成员连接插件：绑定被拒，面板提示让管理员连接（T045）', async ({ ext }) => {
    await ext.loginWeb(seed().owner.viewerSid);
    await ext.connect();
    await ext.loginPdd('MOCK-V1');
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '绑定这家店' }).click();
    await expect(popup.getByText('当前账号是只读成员').first()).toBeVisible();
    expect((await ext.storage<{ readOnlyMember: boolean }>('scheduler')).readOnlyMember).toBe(true);
  });

  test('来自其他网站的页面不能给插件发令牌（externally_connectable 只允许本产品域名）', async ({ ext }) => {
    const p = await ext.context.newPage();
    await p.goto(`${MOCK_PDD}/page`);
    const canSend = await p.evaluate(() => typeof (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage === 'function');
    expect(canSend).toBe(false);
    expect(await ext.storage('auth')).toBeFalsy();
  });
});
