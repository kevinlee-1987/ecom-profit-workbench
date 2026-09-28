import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, test as base, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import type { Faults } from '../mock-pdd/server';
import type { TaobaoFaults } from '../mock-taobao/server';
import { API, EXTENSION_DIR, EXTENSION_ID, MOCK_PDD, MOCK_TAOBAO, SEED_FILE, type ExtensionSeed } from './env';

/**
 * 每个用例一个全新的浏览器环境（独立的用户目录）：加载 e2e 版插件；拿到它的 Service Worker 和弹出面板。
 * 弹出面板用普通标签页打开 chrome-extension://<id>/popup.html（功能与点图标弹出相同）。
 */
export interface Ext {
  readonly context: BrowserContext;
  readonly sw: Worker;
  popup(): Promise<Page>;
  /** 以某个卖家的身份登录本产品网页（写 localhost 上的 sid Cookie） */
  loginWeb(sid: string): Promise<void>;
  /** 在模拟拼多多后台登录某家店 */
  loginPdd(store: string, name?: string): Promise<void>;
  /** 在模拟淘宝后台登录某家店（009）：mall=tmall 为天猫店；alimama=false 时只登录卖家中心 */
  loginTaobao(store: string, opts?: { name?: string; mall?: 'tmall' | 'c2c'; alimama?: boolean }): Promise<void>;
  /** 走一遍 /extension/connect，把设备令牌交给插件 */
  connect(): Promise<void>;
  storage<T>(key: string): Promise<T>;
  /** 在 Service Worker 里改存储（测试准备数据用） */
  setStorage(values: Record<string, unknown>): Promise<void>;
  /** 让某个闹钟马上触发（未打包的插件允许很短的闹钟） */
  fireAlarm(name: string): Promise<void>;
  /** 等到没有进行中的任务（例如绑定后自动开始的第一段回填跑完） */
  idle(): Promise<void>;
  /** 关闭浏览器再用同一个用户目录重新打开（模拟浏览器重启） */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export const seed = (): ExtensionSeed => JSON.parse(readFileSync(SEED_FILE, 'utf8')) as ExtensionSeed;

export async function mockPdd(b: { faults?: Faults; reset?: boolean; session?: null }): Promise<void> {
  const r = await fetch(`${MOCK_PDD}/__control`, { method: 'POST', body: JSON.stringify(b) });
  expect(r.status).toBe(204);
}

export async function mockTaobao(b: { faults?: TaobaoFaults; reset?: boolean }): Promise<void> {
  const r = await fetch(`${MOCK_TAOBAO}/__control`, { method: 'POST', body: JSON.stringify(b) });
  expect(r.status).toBe(204);
}

export interface MockTask {
  kind: string;
  storeId: string;
  via: string;
  from: string;
  to: string;
}
export async function mockPddState(): Promise<{ tasks: MockTask[] }> {
  return (await (await fetch(`${MOCK_PDD}/__state`)).json()) as { tasks: MockTask[] };
}

type ChromeApi = {
  alarms: { clear(n: string): Promise<boolean>; create(n: string, o: { when: number }): Promise<void> };
  storage: { local: { get(k: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } };
};

const ACTIVE = ['QUEUED', 'EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER'];

async function open(dir: string): Promise<{ context: BrowserContext; sw: Worker }> {
  const context = await chromium.launchPersistentContext(dir, {
    channel: 'chromium',
    locale: 'zh-CN',
    args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
  });
  const sw = context.serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${EXTENSION_ID}/`)) ?? (await context.waitForEvent('serviceworker'));
  return { context, sw };
}

async function quiet(sw: Worker): Promise<void> {
  // 启动 1 分钟后的「补一次日常同步」会和用例交错：把下一次日常同步推到很久以后（自动同步另有用例）
  await sw.evaluate(async () => {
    const c = (globalThis as unknown as { chrome: ChromeApi }).chrome;
    const s = ((await c.storage.local.get('scheduler'))['scheduler'] ?? {}) as Record<string, unknown>;
    await c.storage.local.set({ scheduler: { ...s, nextRegularAt: new Date(Date.now() + 86_400_000).toISOString() } });
    await c.alarms.clear('sync-regular');
  });
}

/** 启动一个加载了插件的浏览器 */
export async function launch(): Promise<Ext> {
  const dir = mkdtempSync(join(tmpdir(), 'pdd-ext-'));
  let { context, sw } = await open(dir);
  await quiet(sw);
  const ext: Ext = {
    get context() {
      return context;
    },
    get sw() {
      return sw;
    },
    async popup() {
      const p = await context.newPage();
      await p.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
      return p;
    },
    async loginWeb(sid) {
      await context.addCookies([{ name: 'sid', value: sid, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax', expires: -1 }]);
    },
    async loginPdd(store, name) {
      const p = await context.newPage();
      await p.goto(`${MOCK_PDD}/login?store=${encodeURIComponent(store)}${name ? `&name=${encodeURIComponent(name)}` : ''}`);
      await p.close();
    },
    async loginTaobao(store, opts = {}) {
      const p = await context.newPage();
      const q = new URLSearchParams({ store, name: opts.name ?? `淘宝店 ${store}`, mall: opts.mall ?? 'c2c', ...(opts.alimama === false ? { alimama: '0' } : {}) });
      await p.goto(`${MOCK_TAOBAO}/login?${q.toString()}`);
      await p.close();
    },
    async connect() {
      const p = await context.newPage();
      await p.goto(`${API}/extension/connect?ext=${EXTENSION_ID}`);
      await p.getByRole('button', { name: '确认连接' }).click();
      await expect(p.getByText('已连接')).toBeVisible();
      await p.close();
      await expect.poll(() => ext.storage<{ deviceToken: string } | null>('auth').then((a) => a?.deviceToken ?? null)).not.toBeNull();
    },
    storage: <T,>(key: string) =>
      sw.evaluate(async (k) => {
        const c = (globalThis as unknown as { chrome: ChromeApi }).chrome;
        return (await c.storage.local.get(k))[k];
      }, key) as Promise<T>,
    setStorage: (values) =>
      sw.evaluate(async (v) => {
        const c = (globalThis as unknown as { chrome: ChromeApi }).chrome;
        await c.storage.local.set(v);
      }, values),
    fireAlarm: (name) =>
      sw.evaluate(async (n) => {
        const c = (globalThis as unknown as { chrome: ChromeApi }).chrome;
        await c.alarms.create(n, { when: Date.now() + 300 });
      }, name),
    async idle() {
      await expect
        .poll(async () => Object.values((await ext.storage<Record<string, { state: string }> | undefined>('jobs')) ?? {}).filter((j) => ACTIVE.includes(j.state)).length, { timeout: 120_000 })
        .toBe(0);
    },
    async restart() {
      await context.close();
      ({ context, sw } = await open(dir));
      await quiet(sw);
    },
    async close() {
      await context.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return ext;
}

export const test = base.extend<{ ext: Ext }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture 的写法
  ext: async ({}, use) => {
    await mockPdd({ reset: true });
    await mockTaobao({ reset: true });
    const ext = await launch();
    await use(ext);
    await ext.close();
  },
});

export { expect };
