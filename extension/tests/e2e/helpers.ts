import { expect, seed, type Ext } from './fixtures';

export interface Job {
  storeId: string;
  kind: string;
  subKind?: string;
  purpose: string;
  state: string;
  transport: string;
  rangeFrom: string;
  rangeTo: string;
  batchId?: string;
}

/** 连接插件、登录模拟店铺、绑定 */
export async function bound(ext: Ext, store: string, sid: string): Promise<void> {
  await ext.loginWeb(sid);
  await ext.connect();
  await ext.loginPdd(store, `店铺 ${store}`);
  const popup = await ext.popup();
  await popup.getByRole('button', { name: '绑定这家店' }).click();
  await expect(popup.getByTestId('store-card')).toContainText('已绑定');
  await popup.close();
}

/**
 * 清掉回填进度（插件发现没有要回填的段后自己停止回填），并等第一段回填跑完，之后只有用例自己发起的同步。
 * 只写 backfill 这一个键：同时改 scheduler 会和插件自己的写入互相覆盖。
 */
export async function clearBackfill(ext: Ext): Promise<void> {
  await ext.setStorage({ backfill: [] });
  await ext.idle();
}

/** 第 i 个测试文件用的卖家 */
export const seller = (i: number): string => seed().sellers[i] ?? '';

export const jobs = async (ext: Ext, purpose?: string): Promise<Job[]> =>
  Object.values((await ext.storage<Record<string, Job> | undefined>('jobs')) ?? {}).filter((j) => !purpose || j.purpose === purpose);

export const states = async (ext: Ext, purpose: string) => (await jobs(ext, purpose)).map((j) => j.state).sort();
