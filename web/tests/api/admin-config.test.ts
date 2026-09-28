import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { createOperator, operatorLogin } from '@pdd-profit/server/auth/operator-auth.js';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { authDeps } from '../../lib/deps.js';

/**
 * 008 T024、SC-004：扫描 app/api/admin/llm-providers/** 与 app/api/admin/plans/** 的全部路由方法，每个都要在 CASES 中登记，
 * 然后逐个验证：未登录、卖家会话、插件设备令牌（Bearer）→ 401；运营方未完成二次验证 → 401 TOTP_REQUIRED。
 */
const API = join(import.meta.dirname, '..', '..', 'app', 'api');
type Handler = (req: Request, ctx?: unknown) => Promise<Response>;
const METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name)] : []));
}
const files = [...routeFiles(join(API, 'admin', 'llm-providers')), ...routeFiles(join(API, 'admin', 'plans'))];

const CASES: Record<string, { body?: unknown; params?: Record<string, string> }> = {
  'GET admin/llm-providers': {},
  'POST admin/llm-providers': { body: { name: 'x', baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-xxxxxxxxxxxx', expectedVersion: 0, reason: 'r' } },
  'PUT admin/llm-providers/[id]': { body: { model: 'm', expectedVersion: 0, reason: 'r' }, params: { id: 'x' } },
  'DELETE admin/llm-providers/[id]': { body: { expectedVersion: 0, reason: 'r' }, params: { id: 'x' } },
  'PUT admin/llm-providers/order': { body: { ids: ['x'], expectedVersion: 0, reason: 'r' } },
  'POST admin/llm-providers/test': { body: { id: 'x' } },
  'GET admin/plans': {},
  'PUT admin/plans/[code]': { body: { name: '免费版', limits: {}, expectedVersion: 0, reason: 'r' }, params: { code: 'FREE' } },
};

let sellerSid = '';
let pendingOpSid = '';

beforeAll(async () => {
  const deps = authDeps();
  const phone = `135${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const r = await completeLogin(deps, { phone, hash: phoneHash(phone, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 'test' });
  sellerSid = (await createSession(deps.db, { userId: r.user.id, activeTenantId: r.activeTenantId ?? null, ip: null, userAgent: 'test' })).token;
  // 只完成密码、没有完成动态码的运营方会话
  const username = `op-008-${randomUUID().slice(0, 8)}`;
  await createOperator(deps, username, 'correct horse battery staple');
  pendingOpSid = (await operatorLogin(deps, username, 'correct horse battery staple', null)).token;
});

describe('运营后台配置接口的隔离扫描（008 T024、SC-004）', () => {
  it('每个路由方法都登记了参数；未登录、卖家会话、设备令牌 401；未完成二次验证的运营方 401 TOTP_REQUIRED', async () => {
    const found: Array<{ key: string; fn: Handler }> = [];
    for (const f of files) {
      const mod = (await import(f)) as Partial<Record<(typeof METHODS)[number], Handler>>;
      const path = relative(API, f).split(sep).slice(0, -1).join('/');
      for (const m of METHODS) if (mod[m]) found.push({ key: `${m} ${path}`, fn: mod[m] as Handler });
    }
    expect(found.map((x) => x.key).filter((k) => !(k in CASES))).toEqual([]);
    expect(Object.keys(CASES).filter((k) => !found.some((x) => x.key === k))).toEqual([]);

    const who: Array<[string, Record<string, string>, number, string?]> = [
      ['未登录', {}, 401],
      ['卖家会话', { cookie: `sid=${sellerSid}` }, 401],
      ['设备令牌', { authorization: 'Bearer dev:someTenant:someUser' }, 401],
      ['未完成二次验证的运营方', { cookie: `op_sid=${pendingOpSid}` }, 401, 'TOTP_REQUIRED'],
    ];
    for (const { key, fn } of found) {
      const c = CASES[key] ?? {};
      const [method] = key.split(' ') as [string];
      for (const [label, headers, status, code] of who) {
        const req = new Request(`http://localhost/api/${key.split(' ')[1]}`, {
          method,
          headers: { ...headers, origin: 'http://localhost', 'content-type': 'application/json' },
          ...(c.body === undefined ? {} : { body: JSON.stringify(c.body) }),
        });
        const res = await fn(req, { params: Promise.resolve(c.params ?? {}) });
        const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
        expect({ key, label, status: res.status, ...(code ? { code: body.error?.code } : {}) }).toEqual({ key, label, status, ...(code ? { code } : {}) });
      }
    }
  });
});
