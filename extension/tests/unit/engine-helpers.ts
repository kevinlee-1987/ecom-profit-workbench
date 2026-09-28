import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createMockAdapter } from '../../src/adapters/mock';
import { createMockTaobaoAdapter } from '../../src/adapters/mock-taobao';
import { registerAdapter } from '../../src/core/adapter';
import { setApiFetch } from '../../src/core/api-client';
import type { Clock } from '../../src/core/sync-runner';
import { BackgroundTransport } from '../../src/core/transport';
import { setLocal } from '../../src/storage/local';
import { DEFAULT_REMOTE_CONFIG, type RemoteConfig } from '../../src/storage/types';
import type { Faults } from '../mock-pdd/server';
import type { TaobaoFaults, TaobaoSession } from '../mock-taobao/server';

export const MOCK = 'http://localhost:3299';
export const MOCK_TB = 'http://localhost:3298';

export const control = (b: { faults?: Faults; session?: { storeId: string; storeName: string } | null; reset?: boolean }) =>
  fetch(`${MOCK}/__control`, { method: 'POST', body: JSON.stringify(b) });

export const controlTaobao = (b: { faults?: TaobaoFaults; session?: TaobaoSession | null; alimama?: boolean; reset?: boolean }) =>
  fetch(`${MOCK_TB}/__control`, { method: 'POST', body: JSON.stringify(b) });

/** 插件后台请求带 chrome-extension:// 的 Origin；页面请求不带（模拟后台据此区分，见 requireAntiParam） */
function testTransports() {
  const ext = new BackgroundTransport((u, init) => fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), origin: 'chrome-extension://test' } }));
  const page = new BackgroundTransport((u, init) => fetch(u, init));
  return { transport: (mode: 'BACKGROUND' | 'PAGE') => (mode === 'PAGE' ? page : ext) };
}

export function useMockAdapter(): void {
  registerAdapter(createMockAdapter(testTransports()));
}

/** 009：再注册淘宝测试适配器（对接 tests/mock-taobao，端口 3298） */
export function useMockTaobaoAdapter(): void {
  registerAdapter(createMockTaobaoAdapter(testTransports()));
}

export interface Upload {
  fields: Record<string, string>;
  fileName: string;
  text: string;
}

/** 假的本产品服务端：记录上传、错误上报、同步轮次；批次状态可以预设 */
export function fakeServer(opts: { config?: RemoteConfig; batchStatus?: (u: Upload) => string; uploadError?: (u: Upload) => { status: number; body: unknown } | null } = {}) {
  const uploads: Upload[] = [];
  const errors: Array<Record<string, unknown>> = [];
  const rounds: Array<Record<string, unknown>> = [];
  const batches = new Map<string, Upload>();
  const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  setApiFetch(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/extension/config') return json(200, opts.config ?? DEFAULT_REMOTE_CONFIG);
    if (path === '/api/ingest/uploads') {
      const form = init.body as FormData;
      const fields: Record<string, string> = {};
      let fileName = '';
      let text = '';
      for (const [k, v] of form.entries()) {
        if (typeof v === 'string') fields[k] = v;
        else {
          fileName = v.name;
          text = new TextDecoder().decode(await v.arrayBuffer());
        }
      }
      const u = { fields, fileName, text };
      const err = opts.uploadError?.(u);
      if (err) return json(err.status, err.body);
      uploads.push(u);
      const batchId = `b${uploads.length}`;
      batches.set(batchId, u);
      return json(202, { batchId, status: 'RECEIVED' });
    }
    const m = /^\/api\/ingest\/batches\/(.+)$/.exec(path);
    if (m?.[1]) {
      const u = batches.get(m[1]);
      if (!u) return json(404, { error: { code: 'NOT_FOUND', message: 'x' } });
      return json(200, { batchId: m[1], status: opts.batchStatus?.(u) ?? 'SUCCEEDED', rowCount: u.text.split('\r\n').length - 3, sellerMessage: null });
    }
    if (path === '/api/extension/collect-errors') return errors.push(JSON.parse(String(init.body)) as Record<string, unknown>), json(204, null);
    if (path === '/api/extension/sync-rounds') return rounds.push(JSON.parse(String(init.body)) as Record<string, unknown>), json(204, null);
    return json(404, { error: { code: 'NOT_FOUND', message: path } });
  });
  return { uploads, errors, rounds };
}

/** 测试用时钟：sleep 直接把时间往前拨 */
export function fakeClock(start = new Date('2026-09-28T02:00:00Z')): Clock & { advance(ms: number): void } {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    sleep: async (ms) => void (t += ms),
    advance: (ms) => void (t += ms),
  };
}

/** 已登录插件、已绑定模拟店铺 P1（storeId s1） */
export async function loggedInAndBound(): Promise<void> {
  fakeBrowser.runtime.getManifest = () => ({ manifest_version: 3, name: 't', version: '0.1.0' });
  await setLocal('auth', { deviceToken: 'dev-token-aaaaaaaaaaaaaaaaaaaaaaaa', obtainedAt: '2026-09-28T00:00:00Z' });
  await setLocal('bindings', [{ storeId: 's1', platform: 'PDD', platformStoreId: 'P1', storeName: '模拟店铺 A', syncEnabled: true }]);
  await control({ reset: true, session: { storeId: 'P1', storeName: '模拟店铺 A' } });
}
