import { expect, mockPddState, test, type Ext } from './fixtures';
import { bound, seller } from './helpers';

interface Progress {
  kind: string;
  doneRanges: Array<[string, string]>;
}
const DAY = 86_400_000;
/** 已回填的天数（相邻的段会合并，所以按天数算） */
const done = async (ext: Ext) =>
  ((await ext.storage<Progress[] | undefined>('backfill')) ?? []).reduce((n, b) => n + b.doneRanges.reduce((m, [f, t]) => m + (Date.parse(t) - Date.parse(f)) / DAY + 1, 0), 0);

/** 002 T036：绑定后自动回填 90 天；中途重启浏览器从断点继续，已完成的段不重复上传（US5） */
test.describe('US5 首次绑定后回填历史数据', () => {
  test('绑定后开始回填并显示进度；重启浏览器后继续，已完成的段不重复导出', async ({ ext }) => {
    test.setTimeout(420_000);
    await bound(ext, 'MOCK-B1', seller(3));
    const popup = await ext.popup();
    await expect(popup.getByTestId('backfill')).toContainText('历史数据回填 0/90 天');
    // 第一段（订单最近 31 天）完成
    await expect.poll(() => done(ext), { timeout: 120_000 }).toBeGreaterThanOrEqual(31);
    const first = (await ext.storage<Progress[]>('backfill')).find((b) => b.kind === 'ORDER')?.doneRanges[0];
    expect(first).toBeDefined();

    await ext.restart();
    // 重启后：回填进度还在，继续下一段
    await expect.poll(() => done(ext), { timeout: 180_000 }).toBeGreaterThanOrEqual(62);
    const tasks = (await mockPddState()).tasks.filter((t) => t.storeId === 'MOCK-B1' && t.kind === 'ORDER' && t.from === first?.[0] && t.to === first?.[1]);
    expect(tasks).toHaveLength(1);
  });
});
