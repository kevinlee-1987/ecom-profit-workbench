/**
 * 模拟的拼多多后台（002 T015）：给测试适配器（src/adapters/mock）和端到端测试用。接口和列名都是虚构的。
 *
 * 登录：GET /login?store=P1&name=店A 写 Cookie；没有 Cookie 时用全局登录状态（/__control 的 session，方便在 Node 里测试）。
 * 报表：POST /api/export → GET /api/export/:id（第一次 PENDING，之后 READY）→ GET /download/:id（带个人信息列的 CSV）。
 * 故障开关（POST /__control {faults}）：
 *   rateLimit: n        前 n 次发起导出返回 429
 *   exportTimeout       导出一直不生成
 *   loginExpired        所有接口返回 401
 *   switchStore: 'P2'   发起导出之后，当前登录的店铺变成 P2（模拟切换账号）
 *   requireAntiParam    插件后台直接请求（Origin 是 chrome-extension://）返回 403，只有页面里发的请求能成功
 *   entryChanged        发起导出的返回结构异常（模拟平台改版）
 *   largeFileMb: n      下载的文件大约 n MB
 * GET /__state 查看收到的导出请求（只有类别和日期，用来断言）。
 *
 * 单独运行：`node tests/mock-pdd/main.ts`（Node 自带的类型剥离，只能用可擦除的 TypeScript 语法）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';

export interface Faults {
  rateLimit?: number;
  exportTimeout?: boolean;
  loginExpired?: boolean;
  switchStore?: string;
  requireAntiParam?: boolean;
  entryChanged?: boolean;
  largeFileMb?: number;
}

interface ExportTask {
  id: string;
  storeId: string;
  kind: string;
  subKind: string | null;
  from: string;
  to: string;
  polls: number;
  via: 'extension' | 'page';
}

interface State {
  session: { storeId: string; storeName: string } | null;
  /** switchStore 触发后的登录店铺：优先于 Cookie（模拟在同一个浏览器里切换了账号） */
  switched: { storeId: string; storeName: string } | null;
  faults: Faults;
  rateLimited: number;
  tasks: Map<string, ExportTask>;
}

const HEADER = ['单号', '商品编号', '商品名称', '收货人', '手机号', '收货地址', '金额', '备注'];

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/** 每天一行：带收货人、手机号、地址三列个人信息 */
export function reportCsv(t: Pick<ExportTask, 'storeId' | 'kind' | 'from' | 'to'>, padMb = 0): string {
  const lines = [`# 模拟报表 ${t.kind} ${t.from}~${t.to}`, HEADER.join(',')];
  days(t.from, t.to).forEach((d, i) => {
    lines.push([`${t.kind}-${d.replaceAll('-', '')}-${i}`, `G${i}`, `商品${i}`, '张三', '13912345678', '"浙江省杭州市西湖区文三路 1 号"', '19.90', ''].join(','));
  });
  if (padMb > 0) {
    const filler = ['X-PAD', 'G0', '填充', '李四', '13700000000', '上海市浦东新区世纪大道 100 号', '0.01', 'x'.repeat(900)].join(',');
    const n = Math.ceil((padMb * 1024 * 1024) / filler.length);
    for (let i = 0; i < n; i++) lines.push(filler);
  }
  return lines.join('\r\n') + '\r\n';
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString('utf8')));
    req.on('end', () => resolve(s));
  });
}

export function createMockPdd(): { server: Server; state: State } {
  const state: State = { session: null, switched: null, faults: {}, rateLimited: 0, tasks: new Map() };

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  const sessionOf = (req: IncomingMessage) => {
    if (state.switched) return state.switched;
    const m = /(?:^|;\s*)mock_sess=([^;]+)/.exec(req.headers.cookie ?? '');
    if (m?.[1]) {
      const [storeId, storeName] = decodeURIComponent(m[1]).split('|');
      if (storeId) return { storeId, storeName: storeName ?? storeId };
    }
    return state.session;
  };
  const fromExtension = (req: IncomingMessage) => String(req.headers.origin ?? '').startsWith('chrome-extension://');

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (path === '/__control' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req)) || '{}') as { faults?: Faults; session?: State['session']; reset?: boolean };
        if (b.reset) {
          state.faults = {};
          state.rateLimited = 0;
          state.tasks.clear();
          state.session = null;
          state.switched = null;
        }
        if (b.faults) state.faults = b.faults;
        if (b.session !== undefined) state.session = b.session;
        return send(res, 204, '');
      }
      if (path === '/__state') return send(res, 200, { tasks: [...state.tasks.values()] });

      if (path === '/login') {
        const store = url.searchParams.get('store') ?? 'P1';
        const name = url.searchParams.get('name') ?? `模拟店铺${store}`;
        res.writeHead(200, { 'set-cookie': `mock_sess=${encodeURIComponent(`${store}|${name}`)}; Path=/; SameSite=Lax`, 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<p>已登录 ${store}</p>`);
      }
      if (path === '/logout') {
        res.writeHead(200, { 'set-cookie': 'mock_sess=; Path=/; Max-Age=0', 'content-type': 'text/html; charset=utf-8' });
        return res.end('<p>已退出</p>');
      }
      if (path === '/page') return send(res, 200, '<!doctype html><title>模拟后台</title><p>后台页面</p>', 'text/html; charset=utf-8');

      const sess = sessionOf(req);
      if (state.faults.loginExpired || !sess) return send(res, 401, { error: 'not logged in' });

      if (path === '/api/session') return send(res, 200, { storeId: sess.storeId, storeName: sess.storeName });

      if (state.faults.requireAntiParam && fromExtension(req)) return send(res, 403, { error: 'missing anti param' });

      if (path === '/api/export' && req.method === 'POST') {
        if ((state.faults.rateLimit ?? 0) > state.rateLimited) {
          state.rateLimited++;
          return send(res, 429, { error: 'too frequent' });
        }
        if (state.faults.entryChanged) return send(res, 200, { data: { job: 'changed' } });
        const b = JSON.parse(await readBody(req)) as { kind: string; subKind: string | null; from: string; to: string };
        const id = randomUUID();
        state.tasks.set(id, { id, storeId: sess.storeId, kind: b.kind, subKind: b.subKind, from: b.from, to: b.to, polls: 0, via: fromExtension(req) ? 'extension' : 'page' });
        if (state.faults.switchStore) state.switched = { storeId: state.faults.switchStore, storeName: `模拟店铺${state.faults.switchStore}` };
        return send(res, 200, { taskId: id });
      }

      let m = /^\/api\/export\/([A-Za-z0-9-]+)$/.exec(path);
      if (m?.[1]) {
        const t = state.tasks.get(m[1]);
        if (!t) return send(res, 404, { error: 'no task' });
        t.polls++;
        if (state.faults.exportTimeout || t.polls < 2) return send(res, 200, { state: 'PENDING' });
        return send(res, 200, { state: 'READY', downloadId: t.id });
      }

      m = /^\/download\/([A-Za-z0-9-]+)$/.exec(path);
      if (m?.[1]) {
        const t = state.tasks.get(m[1]);
        if (!t) return send(res, 404, { error: 'no file' });
        const pad = state.faults.largeFileMb && days(t.from, t.to).length > 1 ? state.faults.largeFileMb : 0;
        return send(res, 200, reportCsv(t, pad), 'text/csv; charset=utf-8');
      }

      if (path === '/api/realtime-promo') {
        return send(res, 200, {
          date: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10),
          plans: [{ planId: 'PL1', planName: '搜索计划 1', planType: 'SEARCH', spend: '12.30', gmv: '45.60' }],
        });
      }
      return send(res, 404, { error: 'not found' });
    })().catch(() => send(res, 500, { error: 'mock error' }));
  });
  return { server, state };
}

export function startMockPdd(port = 3299): Promise<{ close: () => Promise<void>; state: State }> {
  const { server, state } = createMockPdd();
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
