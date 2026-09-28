import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockAdapter, MOCK_STRIP_RULE } from '../../src/adapters/mock';
import { AdapterError } from '../../src/core/adapter';
import { stripReport } from '../../src/core/strip';
import { BackgroundTransport } from '../../src/core/transport';
import { startMockPdd, type Faults } from '../mock-pdd/server';

let mock: Awaited<ReturnType<typeof startMockPdd>>;
beforeAll(async () => {
  mock = await startMockPdd(3299);
});
afterAll(() => mock.close());

const control = (b: { faults?: Faults; session?: { storeId: string; storeName: string } | null; reset?: boolean }) =>
  fetch('http://localhost:3299/__control', { method: 'POST', body: JSON.stringify(b) });

/** Node 里没有 Origin 头：用一个会带上 chrome-extension:// Origin 的 fetch 模拟插件后台请求 */
const asExtension = () => new BackgroundTransport((u, init) => fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), origin: 'chrome-extension://abc' } }));
const adapter = () => createMockAdapter({ transport: () => asExtension() });

beforeEach(async () => {
  await control({ reset: true, session: { storeId: 'P1', storeName: '模拟店铺 A' } });
});

/** 002 T015：测试适配器 + 模拟后台，覆盖引擎要处理的各种情况 */
describe('测试适配器对接模拟后台', () => {
  it('识别店铺 → 发起导出 → 查询（先 PENDING 后 READY）→ 下载 → 脱敏后没有个人信息', async () => {
    const a = adapter();
    expect(await a.detectStore()).toEqual({ platformStoreId: 'P1', storeName: '模拟店铺 A' });
    expect(await a.checkLogin()).toEqual({ state: 'OK' });
    const t = { kind: 'ORDER' as const };
    const { ref } = await a.requestExport(t, '2026-09-01', '2026-09-03', 'BACKGROUND');
    expect(await a.pollExport(t, ref, 'BACKGROUND')).toEqual({ state: 'PENDING' });
    const ready = await a.pollExport(t, ref, 'BACKGROUND');
    if (ready.state !== 'READY') throw new Error('应已生成');
    const file = await a.download(t, ready.downloadRef, 'BACKGROUND');
    expect(file.format).toBe('csv');
    const s = stripReport(file.bytes, file.format, MOCK_STRIP_RULE);
    expect(s.rowCount).toBe(3);
    expect(new TextDecoder().decode(s.bytes)).not.toMatch(/张三|13912345678|文三路/);
  });

  it('故障：未登录 → EXPIRED；限流 → RATE_LIMITED；结构异常 → ENTRY_CHANGED；后台请求被拒 → TRANSPORT_REJECTED', async () => {
    await control({ session: null });
    expect(await adapter().checkLogin()).toMatchObject({ state: 'EXPIRED' });
    await control({ session: { storeId: 'P1', storeName: 'A' } });

    const codeOf = async (f: Faults) => {
      await control({ reset: true, session: { storeId: 'P1', storeName: 'A' }, faults: f });
      const e = await adapter()
        .requestExport({ kind: 'ORDER' }, '2026-09-01', '2026-09-01', 'BACKGROUND')
        .catch((x: unknown) => x);
      return e instanceof AdapterError ? [e.code, e.step, e.pageMarker] : e;
    };
    expect(await codeOf({ rateLimit: 1 })).toEqual(['RATE_LIMITED', 'EXPORT_REQUESTED', '/api/export']);
    expect(await codeOf({ entryChanged: true })).toEqual(['ENTRY_CHANGED', 'EXPORT_REQUESTED', '/api/export']);
    expect(await codeOf({ requireAntiParam: true })).toEqual(['TRANSPORT_REJECTED', 'EXPORT_REQUESTED', '/api/export']);
    expect(await codeOf({ loginExpired: true })).toEqual(['LOGIN_EXPIRED', 'EXPORT_REQUESTED', '/api/export']);
  });

  it('切换店铺：发起导出之后，识别到的店铺变了（不缓存，下一次检测立即发现）', async () => {
    await control({ faults: { switchStore: 'P2' } });
    const a = adapter();
    expect(await a.detectStore()).toMatchObject({ platformStoreId: 'P1' });
    await a.requestExport({ kind: 'ORDER' }, '2026-09-01', '2026-09-01', 'BACKGROUND');
    expect(await a.detectStore()).toMatchObject({ platformStoreId: 'P2' });
  });

  it('实时推广花费', async () => {
    expect(await adapter().fetchRealtimePromo()).toMatchObject({ plans: [{ planId: 'PL1', planType: 'SEARCH', spend: '12.30' }] });
  });
});
