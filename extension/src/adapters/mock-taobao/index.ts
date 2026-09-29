import { AdapterError, type LoginScopeInfo, type PlatformAdapter, type ReportTarget, type SyncStep, type TargetInfo, type TransportMode } from '../../core/adapter';
import type { StripRule } from '../../core/strip';
import { BackgroundTransport, NotAllowedError, PageTransport, TransportNetworkError, type AllowRule, type HttpRequest, type HttpResponse, type Transport } from '../../core/transport';
import { browserPageApi } from '../../core/transport-browser';

/**
 * 淘宝测试适配器（009 T017）：对接模拟的淘宝后台（tests/mock-taobao/server.ts），只在 development / e2e 构建中注册。
 * 用来在淘宝版 M0 之前开发和测试多平台同步；接口、字段、列名都是虚构的，**不是**淘宝的真实细节（淘宝适配器等淘宝版 M0，T033）。
 *
 * - 两个登录范围（research R8）：订单、账单、商品在卖家中心（seller，主登录范围），推广在阿里妈妈（alimama）
 * - 识别店铺时带上店铺类型（淘宝店 / 天猫店）
 * - 四类报表都不带子类：M0 前淘宝平台没有子类（服务端按平台注册表校验）
 * - 不支持今日实时推广花费（fetchRealtimePromo 返回 null）
 * - 平台要求安全验证时抛 RISK_CONTROL，插件不自动处理（research R9）
 */
export const MOCK_TAOBAO_ORIGIN = 'http://localhost:3298';

type Scope = 'seller' | 'alimama';

/** 模拟后台允许调用的接口（写成函数：生产构建不注册测试适配器时，整段代码都会被删掉） */
export function mockTaobaoAllowlist(): readonly AllowRule[] {
  const O = MOCK_TAOBAO_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    { method: 'GET', url: new RegExp(`^${O}/seller/api/shop$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/alimama/api/me$`), purpose: 'READ' },
    { method: 'POST', url: new RegExp(`^${O}/(seller|alimama)/api/report/export$`), purpose: 'EXPORT' },
    { method: 'GET', url: new RegExp(`^${O}/(seller|alimama)/api/report/status\\?task=[A-Za-z0-9-]+$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/(seller|alimama)/api/report/file\\?fileId=[A-Za-z0-9-]+$`), purpose: 'READ' },
    { method: 'GET', url: new RegExp(`^${O}/(alimama/)?page$`), purpose: 'READ' },
  ];
}

const TARGETS: TargetInfo[] = [
  { target: { kind: 'ORDER' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31, loginScope: 'seller' },
  { target: { kind: 'BILL' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31, loginScope: 'seller' },
  { target: { kind: 'PROMO' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31, loginScope: 'alimama' },
  { target: { kind: 'PRODUCT' }, transport: 'BACKGROUND', allowPageFallback: true, maxRangeDays: 31, loginScope: 'seller' },
];

/** 卖家中心的报表类型（虚构） */
const SELLER_TYPE: Record<string, string> = { ORDER: 'order', BILL: 'bill', PRODUCT: 'item' };

const LOGIN_SCOPES: Record<Scope, LoginScopeInfo> = {
  seller: { label: '淘宝卖家中心', loginUrl: `${MOCK_TAOBAO_ORIGIN}/login` },
  alimama: { label: '阿里妈妈', loginUrl: `${MOCK_TAOBAO_ORIGIN}/alimama/login` },
};

/** 模拟淘宝报表的虚构列：买家会员名、收货人姓名（打码）、联系手机（打码）、收货地址都要去掉 */
export const MOCK_TAOBAO_STRIP_RULE: StripRule = {
  dropHeaders: ['买家会员名', '收货人姓名', '联系手机', '收货地址'],
  addressHeader: '收货地址',
  provinceHeader: '省份',
  expectHeaders: ['订单编号', '实付金额'],
  idHeaders: ['订单编号', '宝贝ID'],
};

export interface MockTaobaoDeps {
  transport(mode: TransportMode): Transport;
}

const defaultDeps: MockTaobaoDeps = {
  transport: (mode) => (mode === 'PAGE' ? new PageTransport(browserPageApi) : new BackgroundTransport()),
};

const scopeOfTarget = (t: ReportTarget): Scope => (t.kind === 'PROMO' ? 'alimama' : 'seller');

export function createMockTaobaoAdapter(deps: MockTaobaoDeps = defaultDeps): PlatformAdapter {
  const ALLOW = mockTaobaoAllowlist();
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

  async function send(req: HttpRequest, scope: Scope, mode: TransportMode, step: SyncStep, marker: string): Promise<HttpResponse> {
    let res: HttpResponse;
    try {
      res = await deps.transport(mode).send({ ...req, pageUrl: `${MOCK_TAOBAO_ORIGIN}/${scope === 'alimama' ? 'alimama/' : ''}page` }, ALLOW);
    } catch (e) {
      if (e instanceof NotAllowedError) throw new AdapterError('ENTRY_CHANGED', step, marker);
      if (e instanceof TransportNetworkError) throw new AdapterError('NETWORK', step, marker);
      throw e;
    }
    if (res.status === 401) throw new AdapterError('LOGIN_EXPIRED', step, marker);
    if (res.status === 429) throw new AdapterError('RATE_LIMITED', step, marker);
    if (res.status === 403) throw new AdapterError('TRANSPORT_REJECTED', step, marker);
    if (res.status >= 500) throw new AdapterError('NETWORK', step, marker);
    return res;
  }

  /** 返回 {ok: true, …}；要求安全验证（NEED_VERIFY）时抛 RISK_CONTROL；结构不对时视为改版 */
  async function json(req: HttpRequest, scope: Scope, mode: TransportMode, step: SyncStep, marker: string): Promise<Record<string, unknown>> {
    const res = await send(req, scope, mode, step, marker);
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch {
      throw new AdapterError('ENTRY_CHANGED', step, marker);
    }
    if (!isObj(v)) throw new AdapterError('ENTRY_CHANGED', step, marker);
    if (v['ok'] === false && v['code'] === 'NEED_VERIFY') throw new AdapterError('RISK_CONTROL', step, marker);
    if (v['ok'] !== true) throw new AdapterError('ENTRY_CHANGED', step, marker);
    return v;
  }

  /** 不缓存：引擎在发起导出前、下载后、上传前都要靠它发现账号切换（约束 3） */
  async function shop(): Promise<{ platformStoreId: string; storeName: string; shopType: string } | null> {
    const res = await deps.transport('BACKGROUND').send({ method: 'GET', url: `${MOCK_TAOBAO_ORIGIN}/seller/api/shop` }, ALLOW).catch(() => null);
    if (!res || res.status !== 200) return null;
    const v = JSON.parse(new TextDecoder().decode(res.bytes)) as unknown;
    const s = isObj(v) && isObj(v['shop']) ? v['shop'] : null;
    if (!s || typeof s['shopId'] !== 'string' || typeof s['shopName'] !== 'string') return null;
    return { platformStoreId: s['shopId'], storeName: s['shopName'], shopType: s['mallType'] === 'tmall' ? 'TMALL' : 'TAOBAO' };
  }

  async function alimamaLoggedIn(): Promise<boolean> {
    const res = await deps.transport('BACKGROUND').send({ method: 'GET', url: `${MOCK_TAOBAO_ORIGIN}/alimama/api/me` }, ALLOW).catch(() => null);
    return res?.status === 200;
  }

  return {
    platform: 'TAOBAO',
    label: '淘宝',
    shopTypeLabels: { TAOBAO: '淘宝', TMALL: '天猫' },
    adapterVersion: 'mock-taobao-1',
    loginUrl: LOGIN_SCOPES.seller.loginUrl,
    primaryLoginScope: 'seller',
    loginScopes: LOGIN_SCOPES,
    detectStore: shop,
    async checkLogin(scope = 'seller') {
      const ok = scope === 'alimama' ? await alimamaLoggedIn() : (await shop()) !== null;
      const info = LOGIN_SCOPES[scope === 'alimama' ? 'alimama' : 'seller'];
      return ok ? { state: 'OK' } : { state: 'EXPIRED', loginUrl: info.loginUrl };
    },
    targets: () => TARGETS,
    stripRule: () => MOCK_TAOBAO_STRIP_RULE,
    async requestExport(t, from, to, mode) {
      const scope = scopeOfTarget(t);
      const body = JSON.stringify({ ...(scope === 'seller' ? { type: SELLER_TYPE[t.kind] } : {}), start: from, end: to });
      const r = await json({ method: 'POST', url: `${MOCK_TAOBAO_ORIGIN}/${scope}/api/report/export`, headers: { 'content-type': 'application/json' }, body }, scope, mode, 'EXPORT_REQUESTED', `/${scope}/api/report/export`);
      if (typeof r['jobId'] !== 'string') throw new AdapterError('ENTRY_CHANGED', 'EXPORT_REQUESTED', `/${scope}/api/report/export`);
      return { ref: r['jobId'] };
    },
    async pollExport(t, ref, mode) {
      const scope = scopeOfTarget(t);
      const r = await json({ method: 'GET', url: `${MOCK_TAOBAO_ORIGIN}/${scope}/api/report/status?task=${encodeURIComponent(ref)}` }, scope, mode, 'WAITING_EXPORT', `/${scope}/api/report/status`);
      if (r['status'] === 'RUNNING') return { state: 'PENDING' };
      if (r['status'] === 'FINISHED' && typeof r['fileId'] === 'string') return { state: 'READY', downloadRef: r['fileId'] };
      throw new AdapterError('ENTRY_CHANGED', 'WAITING_EXPORT', `/${scope}/api/report/status`);
    },
    async download(t, ref, mode) {
      const scope = scopeOfTarget(t);
      const res = await send({ method: 'GET', url: `${MOCK_TAOBAO_ORIGIN}/${scope}/api/report/file?fileId=${encodeURIComponent(ref)}` }, scope, mode, 'DOWNLOADING', `/${scope}/api/report/file`);
      return { bytes: res.bytes, format: 'csv' };
    },
    fetchRealtimePromo: () => Promise.resolve(null),
  };
}
