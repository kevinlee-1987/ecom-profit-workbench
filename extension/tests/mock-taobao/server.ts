/**
 * 模拟的淘宝后台（009 T016）：给淘宝测试适配器（src/adapters/mock-taobao）和端到端测试用。
 * 接口、字段和列名都是虚构的，**不是**淘宝的真实细节（淘宝适配器等淘宝版 M0，T033–T035）。
 *
 * 两个独立登录的后台（009 research R8）：
 *   卖家中心：Cookie tb_seller=店铺ID|店铺名|店铺类型；/login?store=T1&name=店&mall=tmall 同时登录卖家中心和阿里妈妈，
 *            /login?...&alimama=0 只登录卖家中心
 *   阿里妈妈：Cookie tb_alimama=店铺ID；/alimama/login 用卖家中心的店铺登录阿里妈妈
 * 没有 Cookie 时用全局登录状态（/__control 的 session、alimama，方便在 Node 里测试）。
 * 店铺类型：mall=tmall 为天猫店，mall=c2c 为淘宝店（接口里的字段名 mallType 也是虚构的）。
 *
 * 报表（订单 order、账单 bill、商品 item 在卖家中心；推广在阿里妈妈）：
 *   POST {base}/api/report/export → GET {base}/api/report/status?task=（第一次 RUNNING，之后 FINISHED）→ GET {base}/api/report/file?fileId=
 *   报表里含打码的买家姓名（张*）、打码的手机号（139****5678）、买家会员名和收货地址，用来验证本地脱敏
 * 故障开关（POST /__control {faults}）：
 *   sellerLoginExpired   卖家中心的接口返回 401
 *   alimamaLoginExpired  阿里妈妈的接口返回 401
 *   riskControl          发起导出时要求安全验证（返回 NEED_VERIFY，插件不处理，暂停这一类）
 *   switchStore: 'T2'    发起导出之后，卖家中心当前登录的店铺变成 T2（模拟切换账号）
 *   rateLimit: n         前 n 次发起导出返回 429
 * GET /__state 查看收到的导出请求（只有类别和日期，用来断言）。
 *
 * 单独运行：`node tests/mock-taobao/main.ts`（Node 自带的类型剥离，只能用可擦除的 TypeScript 语法）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';

export interface TaobaoFaults {
  sellerLoginExpired?: boolean;
  alimamaLoginExpired?: boolean;
  riskControl?: boolean;
  switchStore?: string;
  rateLimit?: number;
}

export interface TaobaoSession {
  storeId: string;
  storeName: string;
  /** tmall 为天猫店，c2c 为淘宝店 */
  mall: 'tmall' | 'c2c';
}

interface ReportTask {
  id: string;
  storeId: string;
  /** order / bill / item / promo */
  type: string;
  from: string;
  to: string;
  polls: number;
}

interface State {
  session: TaobaoSession | null;
  /** 全局登录状态下阿里妈妈是否也登录着（默认是） */
  alimama: boolean;
  switched: TaobaoSession | null;
  faults: TaobaoFaults;
  rateLimited: number;
  tasks: Map<string, ReportTask>;
}

const HEADER = ['订单编号', '宝贝ID', '宝贝标题', '买家会员名', '收货人姓名', '联系手机', '收货地址', '实付金额', '备注'];

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/** 每天一行：带打码的姓名和手机号、买家会员名、收货地址 */
export function taobaoCsv(t: Pick<ReportTask, 'type' | 'from' | 'to'>): string {
  const lines = [`# 模拟淘宝报表 ${t.type} ${t.from}~${t.to}`, HEADER.join(',')];
  days(t.from, t.to).forEach((d, i) => {
    lines.push([`TB${t.type.toUpperCase()}${d.replaceAll('-', '')}${i}`, `I${i}`, `宝贝${i}`, 't**1', '张*', '139****5678', '"浙江省杭州市余杭区文一西路 969 号"', '29.90', ''].join(','));
  });
  return lines.join('\r\n') + '\r\n';
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString('utf8')));
    req.on('end', () => resolve(s));
  });
}

const cookie = (req: IncomingMessage, name: string): string | null => {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
  return m?.[1] ? decodeURIComponent(m[1]) : null;
};

export function createMockTaobao(): { server: Server; state: State } {
  const state: State = { session: null, alimama: true, switched: null, faults: {}, rateLimited: 0, tasks: new Map() };

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  const sellerOf = (req: IncomingMessage): TaobaoSession | null => {
    if (state.switched) return state.switched;
    const v = cookie(req, 'tb_seller');
    if (v) {
      const [storeId, storeName, mall] = v.split('|');
      if (storeId) return { storeId, storeName: storeName ?? storeId, mall: mall === 'tmall' ? 'tmall' : 'c2c' };
    }
    return state.session;
  };
  /** 阿里妈妈登录的店铺 ID：Cookie 优先，否则全局状态 */
  const alimamaOf = (req: IncomingMessage): string | null => cookie(req, 'tb_alimama') ?? (state.session && state.alimama ? state.session.storeId : null);

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (path === '/__control' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req)) || '{}') as { faults?: TaobaoFaults; session?: TaobaoSession | null; alimama?: boolean; reset?: boolean };
        if (b.reset) {
          state.faults = {};
          state.rateLimited = 0;
          state.tasks.clear();
          state.session = null;
          state.alimama = true;
          state.switched = null;
        }
        if (b.faults) state.faults = b.faults;
        if (b.session !== undefined) state.session = b.session;
        if (b.alimama !== undefined) state.alimama = b.alimama;
        return send(res, 204, '');
      }
      if (path === '/__state') return send(res, 200, { tasks: [...state.tasks.values()] });

      if (path === '/login') {
        const store = url.searchParams.get('store') ?? 'T1';
        const name = url.searchParams.get('name') ?? `模拟淘宝店${store}`;
        const mall = url.searchParams.get('mall') === 'tmall' ? 'tmall' : 'c2c';
        const cookies = [`tb_seller=${encodeURIComponent(`${store}|${name}|${mall}`)}; Path=/; SameSite=Lax; Max-Age=86400`];
        if (url.searchParams.get('alimama') !== '0') cookies.push(`tb_alimama=${encodeURIComponent(store)}; Path=/; SameSite=Lax; Max-Age=86400`);
        res.writeHead(200, { 'set-cookie': cookies, 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<p>已登录 ${store}</p>`);
      }
      if (path === '/alimama/login') {
        const seller = sellerOf(req);
        res.writeHead(200, { ...(seller ? { 'set-cookie': `tb_alimama=${encodeURIComponent(seller.storeId)}; Path=/; SameSite=Lax; Max-Age=86400` } : {}), 'content-type': 'text/html; charset=utf-8' });
        return res.end(seller ? `<p>已登录阿里妈妈 ${seller.storeId}</p>` : '<p>请先登录卖家中心</p>');
      }
      if (path === '/logout') {
        res.writeHead(200, { 'set-cookie': ['tb_seller=; Path=/; Max-Age=0', 'tb_alimama=; Path=/; Max-Age=0'], 'content-type': 'text/html; charset=utf-8' });
        return res.end('<p>已退出</p>');
      }
      if (path === '/page' || path === '/alimama/page') return send(res, 200, '<!doctype html><title>模拟淘宝后台</title><p>后台页面</p>', 'text/html; charset=utf-8');

      const alimama = path.startsWith('/alimama/');
      const seller = sellerOf(req);
      if (alimama) {
        const id = alimamaOf(req);
        if (state.faults.alimamaLoginExpired || !id || !seller || id !== seller.storeId) return send(res, 401, { error: 'alimama not logged in' });
      } else if (state.faults.sellerLoginExpired || !seller) return send(res, 401, { error: 'seller not logged in' });
      if (!seller) return send(res, 401, { error: 'not logged in' });

      if (path === '/seller/api/shop') return send(res, 200, { shop: { shopId: seller.storeId, shopName: seller.storeName, mallType: seller.mall } });
      if (path === '/alimama/api/me') return send(res, 200, { memberId: seller.storeId });

      const base = alimama ? '/alimama/api/report' : '/seller/api/report';
      if (path === `${base}/export` && req.method === 'POST') {
        if ((state.faults.rateLimit ?? 0) > state.rateLimited) {
          state.rateLimited++;
          return send(res, 429, { error: 'too frequent' });
        }
        if (state.faults.riskControl) return send(res, 200, { ok: false, code: 'NEED_VERIFY', verifyUrl: '/verify' });
        const b = JSON.parse(await readBody(req)) as { type?: string; start: string; end: string };
        const id = randomUUID();
        state.tasks.set(id, { id, storeId: seller.storeId, type: alimama ? 'promo' : (b.type ?? 'order'), from: b.start, to: b.end, polls: 0 });
        if (state.faults.switchStore) state.switched = { storeId: state.faults.switchStore, storeName: `模拟淘宝店${state.faults.switchStore}`, mall: seller.mall };
        return send(res, 200, { ok: true, jobId: id });
      }
      if (path === `${base}/status`) {
        const t = state.tasks.get(url.searchParams.get('task') ?? '');
        if (!t) return send(res, 404, { error: 'no job' });
        t.polls++;
        if (t.polls < 2) return send(res, 200, { ok: true, status: 'RUNNING' });
        return send(res, 200, { ok: true, status: 'FINISHED', fileId: t.id });
      }
      if (path === `${base}/file`) {
        const t = state.tasks.get(url.searchParams.get('fileId') ?? '');
        if (!t) return send(res, 404, { error: 'no file' });
        return send(res, 200, taobaoCsv(t), 'text/csv; charset=utf-8');
      }
      return send(res, 404, { error: 'not found' });
    })().catch(() => send(res, 500, { error: 'mock error' }));
  });
  return { server, state };
}

export function startMockTaobao(port = 3298): Promise<{ close: () => Promise<void>; state: State }> {
  const { server, state } = createMockTaobao();
  return new Promise((resolve) => {
    // 不指定地址：同时监听 IPv4 和 IPv6，localhost 解析成哪个都能连上
    server.listen(port, () =>
      resolve({
        state,
        close: () => new Promise<void>((r) => server.close(() => r())),
      }),
    );
  });
}
