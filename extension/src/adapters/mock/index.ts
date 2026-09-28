import { AdapterError, type PlatformAdapter, type ReportTarget, type SyncStep, type TargetInfo, type TransportMode } from '../../core/adapter';
import type { StripRule } from '../../core/strip';
import { BackgroundTransport, NotAllowedError, PageTransport, TransportNetworkError, type AllowRule, type HttpRequest, type HttpResponse, type Transport } from '../../core/transport';
import { browserPageApi } from '../../core/transport-browser';

/**
 * 测试适配器：对接模拟的拼多多后台（tests/mock-pdd/server.ts），只在 development / e2e 构建中注册。
 * 用来在 M0 之前开发和测试同步引擎；列名、接口都是虚构的，**不是**拼多多的真实细节（拼多多适配器等 M0，T018）。
 */
export const MOCK_ORIGIN = 'http://localhost:3299';

/** 模拟后台允许调用的接口（写成函数：生产构建不注册测试适配器时，整段代码都会被删掉） */
export function mockAllowlist(): readonly AllowRule[] {
  const O = MOCK_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    { method: 'GET', url: new RegExp(`^${O}/api/session$`), purpose: 'READ' },
    { method: 'POST', url: new RegExp(`^${O}/api/export$`), purpose: 'EXPORT' },
    { method: 'GET', url: new RegExp(`^${O}/api/export/[A-Za-z0-9-]+$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/download/[A-Za-z0-9-]+$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/api/realtime-promo$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/page$`), purpose: 'READ' },
  ];
}

const TARGETS: TargetInfo[] = [
  { target: { kind: 'ORDER' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
  { target: { kind: 'BILL', subKind: 'FUND_DETAIL' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
  { target: { kind: 'PROMO', subKind: 'SEARCH' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
  { target: { kind: 'PRODUCT' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31 },
];

/** 模拟后台报表的虚构列：每类都带「收货人、手机号、收货地址」三列个人信息，用来验证本地脱敏 */
export const MOCK_STRIP_RULE: StripRule = {
  dropHeaders: ['收货人', '手机号', '收货地址'],
  addressHeader: '收货地址',
  provinceHeader: '省份',
  expectHeaders: ['单号', '金额'],
  idHeaders: ['单号', '商品编号'],
};

export interface MockAdapterDeps {
  transport(mode: TransportMode): Transport;
}

const defaultDeps: MockAdapterDeps = {
  transport: (mode) => (mode === 'PAGE' ? new PageTransport(browserPageApi) : new BackgroundTransport()),
};

export function createMockAdapter(deps: MockAdapterDeps = defaultDeps): PlatformAdapter {
  const MOCK_ALLOWLIST = mockAllowlist();
  let cache: { at: number; value: { platformStoreId: string; storeName: string } | null } | null = null;

  async function send(req: HttpRequest, mode: TransportMode, step: SyncStep, marker: string): Promise<HttpResponse> {
    let res: HttpResponse;
    try {
      res = await deps.transport(mode).send({ ...req, pageUrl: `${MOCK_ORIGIN}/page` }, MOCK_ALLOWLIST);
    } catch (e) {
      if (e instanceof NotAllowedError) throw new AdapterError('ENTRY_CHANGED', step, marker);
      if (e instanceof TransportNetworkError) throw new AdapterError('NETWORK', step, marker);
      throw e;
    }
    if (res.status === 401) throw new AdapterError('LOGIN_EXPIRED', step, marker);
    if (res.status === 429) throw new AdapterError('RATE_LIMITED', step, marker);
    // 模拟「后台请求缺少页面生成的参数」：只有页面请求能成功
    if (res.status === 403) throw new AdapterError('TRANSPORT_REJECTED', step, marker);
    if (res.status >= 500) throw new AdapterError('NETWORK', step, marker);
    return res;
  }

  async function json<T>(req: HttpRequest, mode: TransportMode, step: SyncStep, marker: string, guard: (v: unknown) => v is T): Promise<T> {
    const res = await send(req, mode, step, marker);
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch {
      throw new AdapterError('ENTRY_CHANGED', step, marker);
    }
    // 返回结构和预期不一致：疑似改版
    if (!guard(v)) throw new AdapterError('ENTRY_CHANGED', step, marker);
    return v;
  }

  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

  async function session(): Promise<{ platformStoreId: string; storeName: string } | null> {
    if (cache && Date.now() - cache.at < 10_000) return cache.value;
    const res = await deps.transport('BACKGROUND').send({ method: 'GET', url: `${MOCK_ORIGIN}/api/session` }, MOCK_ALLOWLIST).catch(() => null);
    let value: { platformStoreId: string; storeName: string } | null = null;
    if (res && res.status === 200) {
      const v = JSON.parse(new TextDecoder().decode(res.bytes)) as unknown;
      if (isObj(v) && typeof v['storeId'] === 'string' && typeof v['storeName'] === 'string') value = { platformStoreId: v['storeId'], storeName: v['storeName'] };
    }
    cache = { at: Date.now(), value };
    return value;
  }

  const body = (t: ReportTarget, from: string, to: string) => JSON.stringify({ kind: t.kind, subKind: t.subKind ?? null, from, to });

  return {
    platform: 'PDD',
    adapterVersion: 'mock-1',
    loginUrl: `${MOCK_ORIGIN}/login`,
    detectStore: session,
    async checkLogin() {
      return (await session()) ? { state: 'OK' } : { state: 'EXPIRED', loginUrl: `${MOCK_ORIGIN}/login` };
    },
    targets: () => TARGETS,
    stripRule: () => MOCK_STRIP_RULE,
    async requestExport(t, from, to, mode) {
      const r = await json(
        { method: 'POST', url: `${MOCK_ORIGIN}/api/export`, headers: { 'content-type': 'application/json' }, body: body(t, from, to) },
        mode,
        'EXPORT_REQUESTED',
        '/api/export',
        (v): v is { taskId: string } => isObj(v) && typeof v['taskId'] === 'string',
      );
      return { ref: r.taskId };
    },
    async pollExport(_t, ref, mode) {
      const r = await json(
        { method: 'GET', url: `${MOCK_ORIGIN}/api/export/${ref}` },
        mode,
        'WAITING_EXPORT',
        '/api/export/:id',
        (v): v is { state: string } => isObj(v) && typeof v['state'] === 'string',
      );
      const v = r as { state: string; downloadId?: unknown; code?: unknown };
      if (v.state === 'PENDING') return { state: 'PENDING' };
      if (v.state === 'READY' && typeof v.downloadId === 'string') return { state: 'READY', downloadRef: v.downloadId };
      if (v.state === 'FAILED') return { state: 'FAILED', code: typeof v.code === 'string' ? v.code : 'UNKNOWN' };
      throw new AdapterError('ENTRY_CHANGED', 'WAITING_EXPORT', '/api/export/:id');
    },
    async download(_t, ref, mode) {
      const res = await send({ method: 'GET', url: `${MOCK_ORIGIN}/download/${ref}` }, mode, 'DOWNLOADING', '/download/:id');
      return { bytes: res.bytes, format: res.contentType.includes('spreadsheetml') ? 'xlsx' : 'csv' };
    },
    async fetchRealtimePromo() {
      const isPromo = (v: unknown): v is { date: string; plans: Array<{ planId: string; planName: string; planType: string; spend: string; gmv: string }> } =>
        isObj(v) && typeof v['date'] === 'string' && Array.isArray(v['plans']);
      return json({ method: 'GET', url: `${MOCK_ORIGIN}/api/realtime-promo` }, 'BACKGROUND', 'DOWNLOADING', '/api/realtime-promo', isPromo);
    },
  };
}
