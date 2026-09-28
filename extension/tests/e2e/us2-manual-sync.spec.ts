import { API } from './env';
import { expect, mockPdd, mockPddState, test } from './fixtures';
import { bound, clearBackfill, jobs, seller, states } from './helpers';

/** 服务端视角的同步状态（每类报表最近一次的结果） */
async function serverStatus(sid: string, storeId: string): Promise<Array<{ kind: string; status: string }>> {
  const r = (await (await fetch(`${API}/api/ingest/status?storeId=${storeId}`, { headers: { cookie: `sid=${sid}` } })).json()) as { items?: Array<{ kind: string; lastResult: string }> };
  return (r.items ?? []).map((i) => ({ kind: i.kind, status: i.lastResult }));
}

/** 002 T021：手动同步四类报表（US2） */
test.describe('US2 手动同步', () => {
  test('立即同步：四类报表都上传；服务端没有检出买家信息（插件本地已去掉）；面板显示结果', async ({ ext }) => {
    await bound(ext, 'MOCK-S1', seller(0));
    // 绑定后第一段回填已经开始：这时点「立即同步」会排在它后面，这一段完成后马上开始
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect(popup.getByRole('status')).toContainText('这一段完成后马上开始同步');
    await ext.setStorage({ backfill: [] });
    await expect.poll(() => states(ext, 'MANUAL'), { timeout: 150_000 }).toEqual(['DONE', 'DONE', 'DONE', 'DONE']);
    for (const label of ['订单', '资金明细', '搜索推广', '商品数据']) await expect(popup.locator('.kind', { hasText: label }).locator('.kind-state')).toContainText('✓');

    const bindings = await ext.storage<Array<{ storeId: string; platformStoreId: string }>>('bindings');
    const storeId = bindings.find((b) => b.platformStoreId === 'MOCK-S1')?.storeId ?? '';
    const status = await serverStatus(seller(0), storeId);
    expect(status.length).toBeGreaterThanOrEqual(4);
    for (const b of status) expect(b.status).not.toBe('REJECTED_PII');
  });

  test('同步中切换了店铺：任务中止（ABORTED_STORE_CHANGED），这一轮没有上传', async ({ ext }) => {
    await bound(ext, 'MOCK-S2', seller(0));
    await clearBackfill(ext);
    await mockPdd({ faults: { switchStore: 'MOCK-OTHER' } });
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect.poll(() => states(ext, 'MANUAL'), { timeout: 60_000 }).toContain('ABORTED_STORE_CHANGED');
    expect((await jobs(ext, 'MANUAL')).every((j) => !j.batchId)).toBe(true);
  });

  test('后台请求被拒：自动改用后台页面请求，成功同步', async ({ ext }) => {
    await bound(ext, 'MOCK-S3', seller(0));
    await clearBackfill(ext);
    await mockPdd({ faults: { requireAntiParam: true } });
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect.poll(async () => (await jobs(ext, 'MANUAL')).filter((j) => j.state === 'DONE' && j.transport === 'PAGE').length, { timeout: 150_000 }).toBe(4);
    expect((await mockPddState()).tasks.some((t) => t.via === 'page')).toBe(true);
  });

  test('平台改版：这一类暂停，面板提示并提供重试；修好后点「重试」恢复（SC-007）', async ({ ext }) => {
    await bound(ext, 'MOCK-S4', seller(0));
    await clearBackfill(ext);
    await mockPdd({ faults: { entryChanged: true } });
    const popup = await ext.popup();
    await popup.getByRole('button', { name: '立即同步' }).click();
    await expect(popup.getByTestId('alerts')).toContainText('可能改版了', { timeout: 60_000 });
    await expect(popup.locator('.kind', { hasText: '订单' }).getByRole('button', { name: '重试' })).toBeVisible();

    await mockPdd({ faults: {} });
    await popup.locator('.kind', { hasText: '订单' }).getByRole('button', { name: '重试' }).click();
    await expect.poll(async () => (await jobs(ext, 'MANUAL')).find((j) => j.kind === 'ORDER')?.state, { timeout: 150_000 }).toBe('DONE');
    await expect(popup.locator('.kind', { hasText: '订单' }).locator('.kind-state')).toContainText('✓');
  });
});
