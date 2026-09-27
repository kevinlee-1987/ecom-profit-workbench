import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { randomInt } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { authDeps } from '../../lib/deps.js';
import { ROUTE_GUARD, type RouteGuardInfo } from '../../lib/route-context.js';

/**
 * 001 T061（research R8）：
 * - app/api 下每个 Route Handler 都必须经过 withUser / withSession / withPublic / withOperator 包装，否则测试失败
 * - 业务写接口（withUser）用只读成员（VIEWER）调用都返回 403；只有下面列出的例外
 * - 运营方接口用业务会话调用返回 401
 */
const API_DIR = join(import.meta.dirname, '..', '..', 'app', 'api');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** 只读成员也可以调用的业务写接口（permissions.md 允许 VIEWER 的 action，或只是插件状态上报、不改业务数据） */
const VIEWER_ALLOWED: Record<string, string> = {
  'POST extension/collect-errors': '插件上报采集失败，只写诊断记录',
  'POST extension/sync-rounds': '插件上报一轮同步的汇总，只写状态记录',
  'DELETE devices/[id]': '撤销自己的插件令牌；撤销别人的令牌在服务层按 device.revokeOthers 判断',
  'POST tenants/current/ownership-transfer/[id]/accept': '只有被转让的人本人可以接受（服务层校验，对方必须是 ADMIN）',
  'POST diagnosis/runs': 'permissions.md：aiDiagnosis.run 所有角色都有（仍受配额限制）',
  'POST diagnosis/intent': 'permissions.md：aiDiagnosis.run 所有角色都有（仍受配额限制）',
};

type Handler = ((req: Request, ctx?: unknown) => Promise<Response>) & { [ROUTE_GUARD]?: RouteGuardInfo };
interface Route {
  path: string;
  method: (typeof METHODS)[number];
  fn: Handler;
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return routeFiles(p);
    return e.name === 'route.ts' ? [p] : [];
  });
}

const routes: Route[] = [];
let viewerSid = '';

/** 动态路由参数一律给一个占位值（权限校验在进入处理函数之前完成） */
const anyParams = { params: Promise.resolve(new Proxy({}, { get: () => 'placeholder' })) };

const call = (r: Route, cookie: string) =>
  r.fn(
    new Request(`http://localhost/api/${r.path}`, {
      method: r.method,
      headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
      ...(WRITES.has(r.method) ? { body: '{}' } : {}),
    }),
    anyParams,
  );

beforeAll(async () => {
  for (const file of routeFiles(API_DIR)) {
    const mod = (await import(file)) as Partial<Record<(typeof METHODS)[number], Handler>>;
    const path = relative(API_DIR, file).split(sep).slice(0, -1).join('/');
    for (const method of METHODS) {
      const fn = mod[method];
      if (fn) routes.push({ path, method, fn });
    }
  }

  // 所有者建租户，另一个人以 VIEWER 身份加入并把当前租户切到这里
  const deps = authDeps();
  const phone = () => `137${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const login = (p: string) => completeLogin(deps, { phone: p, hash: phoneHash(p, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 'test' });
  const owner = await login(phone());
  const viewer = await login(phone());
  const tenantId = owner.activeTenantId ?? '';
  await deps.db.membership.create({ data: { tenantId, userId: viewer.user.id, role: 'VIEWER' } });
  viewerSid = (await createSession(deps.db, { userId: viewer.user.id, activeTenantId: tenantId, ip: null, userAgent: 'test' })).token;
}, 60_000);

describe('Route Handler 的身份与权限覆盖（001 T061）', () => {
  it('每个 Route Handler 都经过 withUser / withSession / withPublic / withOperator 包装', () => {
    expect(routes.length).toBeGreaterThan(30);
    const unguarded = routes.filter((r) => !r.fn[ROUTE_GUARD]).map((r) => `${r.method} ${r.path}`);
    expect(unguarded).toEqual([]);
  });

  it('只读成员调用业务写接口一律 403（例外见 VIEWER_ALLOWED）', async () => {
    const writes = routes.filter((r) => WRITES.has(r.method) && r.fn[ROUTE_GUARD]?.kind === 'user');
    expect(writes.length).toBeGreaterThan(15);
    const leaked: string[] = [];
    for (const r of writes) {
      const key = `${r.method} ${r.path}`;
      if (key in VIEWER_ALLOWED) continue;
      const res = await call(r, `sid=${viewerSid}`);
      if (res.status !== 403) leaked.push(`${key} → ${res.status}`);
    }
    expect(leaked).toEqual([]);
  });

  it('例外清单里的接口确实存在（防止改名后清单失效）', () => {
    const keys = new Set(routes.map((r) => `${r.method} ${r.path}`));
    expect(Object.keys(VIEWER_ALLOWED).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('运营方接口不接受业务会话（401）', async () => {
    const ops = routes.filter((r) => r.fn[ROUTE_GUARD]?.kind === 'operator');
    expect(ops.length).toBeGreaterThan(5);
    for (const r of ops) expect({ route: `${r.method} ${r.path}`, status: (await call(r, `sid=${viewerSid}`)).status }).toEqual({ route: `${r.method} ${r.path}`, status: 401 });
  });
});
