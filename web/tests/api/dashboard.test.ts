import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { bindStore } from '@pdd-profit/server/tenancy/store.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { authDeps } from '../../lib/deps.js';

/**
 * 看板接口（006 T028/T034/T040/T046/T051/T056、T057 隔离、T058 只读）：
 * 扫描 app/api/profit/** 和 app/api/dashboard/** 的全部路由，每个路由都要在 CASES 中登记测试参数（新增接口不会漏测，SC-005），
 * 然后对每个路由执行 contracts/dashboard-api.md 第 4 节的负向清单，并验证正常响应。
 */
const API = join(import.meta.dirname, '..', '..', 'app', 'api');
type Handler = (req: Request, ctx?: unknown) => Promise<Response>;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name)] : []));
}
const files = [...routeFiles(join(API, 'profit')), ...routeFiles(join(API, 'dashboard'))];
const pathOf = (f: string) => relative(API, f).split(sep).slice(0, -1).join('/');

const RANGE = 'from=2026-09-20&to=2026-09-26';
/** 每个路由的查询参数：{S} 替换为店铺 ID；params 是动态路由段 */
const CASES: Record<string, { query: string; params?: Record<string, string>; okStatus?: number }> = {
  'profit/summary': { query: `storeIds={S}&${RANGE}` },
  'profit/products': { query: `storeIds={S}&${RANGE}` },
  'profit/products/[productId]/skus': { query: `storeId={S}&${RANGE}`, params: { productId: 'P1' } },
  'profit/orders': { query: `storeId={S}&${RANGE}` },
  'profit/orders/[orderId]/events': { query: 'storeId={S}', params: { orderId: 'NO-SUCH-ORDER' }, okStatus: 404 },
  'profit/breakeven': { query: 'storeIds={S}&window=7' },
  'profit/variance': { query: `storeId={S}&${RANGE}` },
  'dashboard/alerts': { query: `storeIds={S}&${RANGE}` },
  'dashboard/stores-overview': { query: `storeIds={S}&${RANGE}` },
  'dashboard/breakeven-realtime': { query: 'storeIds={S}' },
  'dashboard/funnel': { query: `storeIds={S}&${RANGE}` },
  'dashboard/export': { query: `view=overview&storeIds={S}&${RANGE}` },
};

const handlers = new Map<string, Handler>();
let mine = { sid: '', store: '', tenantId: '' };
let other = { sid: '', store: '' };

async function tenant() {
  const deps = authDeps();
  const phone = `136${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const r = await completeLogin(deps, { phone, hash: phoneHash(phone, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 'test' });
  const tenantId = r.activeTenantId ?? '';
  const scope = { tenantId };
  const { storeId } = await bindStore({ db: deps.db, redis: deps.redis }, { scope, userId: r.user.id, role: 'OWNER', via: 'session' }, { platform: 'PDD', platformStoreId: `PDD-${randomUUID().slice(0, 8)}`, storeName: '店' });
  const runId = `run-${randomUUID().slice(0, 8)}`;
  await deps.db.storeProfitState.create({ data: { tenantId, storeId, activeRunId: runId } });
  await deps.db.profitDaily.create({
    data: { tenantId, storeId, runId, productId: 'P1', bizDate: new Date('2026-09-22T00:00:00Z'), dateBasis: 'ORDER_DATE', orderCount: 2, costMissingCount: 0, income: '300', costedIncome: '300', estimatedProfit: '60', actualProfit: '0', combinedProfit: '60', settledOrderCount: 0, settledIncome: '0', promoPendingCount: 0, byFeeKind: {} },
  });
  const sid = (await createSession(deps.db, { userId: r.user.id, activeTenantId: tenantId, ip: null, userAgent: 'test' })).token;
  return { sid, store: storeId, tenantId };
}

function call(path: string, cookie: string | null, store: string) {
  const c = CASES[path];
  if (!c) throw new Error(`${path} 没有登记测试参数`);
  const req = new Request(`http://localhost/api/${path}?${c.query.replaceAll('{S}', store)}`, { headers: cookie ? { cookie } : {} });
  return (handlers.get(path) as Handler)(req, { params: Promise.resolve(c.params ?? {}) });
}

beforeAll(async () => {
  for (const f of files) {
    const mod = (await import(f)) as { GET?: Handler };
    if (mod.GET) handlers.set(pathOf(f), mod.GET);
  }
  mine = await tenant();
  other = await tenant();
}, 60_000);

describe('看板接口（006）', () => {
  it('T058 只读：看板和利润读接口的 route 文件只导出 GET', () => {
    const writers = files.filter((f) => /export (const|async function|function) (POST|PUT|PATCH|DELETE)\b/.test(readFileSync(f, 'utf8'))).map(pathOf);
    expect(writers).toEqual([]);
  });

  it('T057：每个路由都登记了测试参数', () => {
    expect([...handlers.keys()].filter((p) => !(p in CASES))).toEqual([]);
    expect(Object.keys(CASES).filter((p) => !handlers.has(p))).toEqual([]);
  });

  it('正常响应：金额为字符串，带 rebuildingStoreIds、visibleFrom、clampedFrom；导出返回 xlsx', async () => {
    for (const path of handlers.keys()) {
      const res = await call(path, `sid=${mine.sid}`, mine.store);
      expect({ path, status: res.status }).toEqual({ path, status: CASES[path]?.okStatus ?? 200 });
      if (path === 'dashboard/export') {
        expect(res.headers.get('content-type')).toContain('spreadsheetml');
        expect(res.headers.get('content-disposition')).toContain(encodeURIComponent('利润总览_全部店铺_2026-09-20_2026-09-26.xlsx'));
      } else if (res.status === 200) {
        expect({ path, body: await res.json() }).toMatchObject({ path, body: { rebuildingStoreIds: [], visibleFrom: null, clampedFrom: false } });
      }
    }
    const s = (await (await call('profit/summary', `sid=${mine.sid}`, mine.store)).json()) as { totals: { income: unknown; combinedProfit: unknown } };
    expect(s.totals).toMatchObject({ income: '300.0000', combinedProfit: '60.0000' });
  });

  it('负向清单：其他租户的店铺 404 且与不存在的店铺逐字节一致；混入一个 404；运营方会话 401；未登录 401', async () => {
    for (const path of handlers.keys()) {
      const foreign = await call(path, `sid=${mine.sid}`, other.store);
      const missing = await call(path, `sid=${mine.sid}`, 'no-such-store');
      expect({ path, status: foreign.status }).toEqual({ path, status: 404 });
      expect({ path, body: await foreign.text() }).toEqual({ path, body: await missing.text() });
      const mixed = await call(path, `sid=${mine.sid}`, `${mine.store},${other.store}`);
      expect({ path, mixed: mixed.status }).toEqual({ path, mixed: 404 });
      expect({ path, status: (await call(path, 'op_sid=anything', mine.store)).status }).toEqual({ path, status: 401 });
      expect({ path, status: (await call(path, null, mine.store)).status }).toEqual({ path, status: 401 });
    }
  });

  it('其他租户店铺的订单号 → 404；统计期超出套餐 → 400；非法日期 → 400', async () => {
    const r = await call('profit/orders/[orderId]/events', `sid=${mine.sid}`, other.store);
    expect(r.status).toBe(404);
    const breakeven = handlers.get('profit/breakeven') as Handler;
    const bad = await breakeven(new Request(`http://localhost/api/profit/breakeven?storeIds=${mine.store}&window=5`, { headers: { cookie: `sid=${mine.sid}` } }));
    expect(bad.status).toBe(400);
    const summary = handlers.get('profit/summary') as Handler;
    expect((await summary(new Request(`http://localhost/api/profit/summary?from=2026-09-26&to=2026-09-01`, { headers: { cookie: `sid=${mine.sid}` } }))).status).toBe(400);
  });
});
