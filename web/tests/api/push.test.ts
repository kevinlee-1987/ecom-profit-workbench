import { randomInt } from 'node:crypto';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { createPushDeps } from '@pdd-profit/server/push/factory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DELETE, GET, PUT } from '../../app/api/push/config/route.js';
import { POST as sendTest } from '../../app/api/push/test/route.js';
import { authDeps, setPushDepsForTest } from '../../lib/deps.js';

/** 推送设置接口（007 T037，contracts/http-api.md 第 2、3 节）：任何响应都不出现完整 Webhook 地址（SC-006） */
const KEY = '9f8e7d6c-5b4a-3a2b-1c0d-0e1f2a3b4c5d';
const URL = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;
const sent: string[] = [];
let owner = '';
let viewer = '';
let other = '';

async function session(role: 'OWNER' | 'VIEWER', tenantId?: string) {
  const deps = authDeps();
  const phone = `133${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const r = await completeLogin(deps, { phone, hash: phoneHash(phone, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 't' });
  const tid = tenantId ?? (r.activeTenantId as string);
  if (tenantId) await deps.db.membership.create({ data: { tenantId, userId: r.user.id, role } });
  return { sid: (await createSession(deps.db, { userId: r.user.id, activeTenantId: tid, ip: null, userAgent: 't' })).token, tenantId: tid };
}

const req = (method: string, sid: string | null, body?: unknown) =>
  new Request('http://localhost/api/push/config', { method, headers: { ...(sid ? { cookie: `sid=${sid}` } : {}), origin: 'http://localhost', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

beforeAll(async () => {
  const deps = authDeps();
  const base = createPushDeps({ db: deps.db, redis: deps.redis });
  setPushDepsForTest({
    ...base,
    fetchImpl: (async (_u: string, init: RequestInit) => {
      sent.push(init.body as string);
      return new Response(JSON.stringify({ errcode: 0 }));
    }) as unknown as typeof fetch,
  });
  const o = await session('OWNER');
  owner = o.sid;
  viewer = (await session('VIEWER', o.tenantId)).sid;
  other = (await session('OWNER')).sid;
}, 60_000);
afterAll(() => setPushDepsForTest(null));

describe('推送设置接口（007）', () => {
  it('保存、读取、测试消息；响应只有脱敏地址', async () => {
    const bad = await PUT(req('PUT', owner, { webhookUrl: 'https://evil.com/hook' }));
    expect(bad.status).toBe(400);
    expect((await bad.json()) as unknown).toMatchObject({ error: { message: '请填写企业微信群机器人的 Webhook 地址' } });
    const saved = await PUT(req('PUT', owner, { webhookUrl: URL }));
    const text = await saved.text();
    expect(saved.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ configured: true, webhookMasked: '…key=9f8e****4c5d' });
    for (const s of [owner, viewer]) expect(await (await GET(req('GET', s))).text()).not.toContain(KEY);
    expect(text).not.toContain(KEY);
    const t = await sendTest(new Request('http://localhost/api/push/test', { method: 'POST', headers: { cookie: `sid=${owner}`, origin: 'http://localhost' } }));
    expect(await t.json()).toEqual({ ok: true });
    expect(sent.at(-1)).toContain('已连通');
    expect((await PUT(req('PUT', owner, { enabled: { daily: false }, expectedVersion: 0 }))).status).toBe(409);
  });

  it('只读成员可以看，不能改、不能删、不能发测试；其他租户看到的是自己的（未配置）；未登录、运营方会话 401', async () => {
    const v = (await (await GET(req('GET', viewer))).json()) as { configured: boolean };
    expect(v.configured).toBe(true);
    expect((await PUT(req('PUT', viewer, { enabled: { daily: false } }))).status).toBe(403);
    expect((await DELETE(req('DELETE', viewer))).status).toBe(403);
    expect((await sendTest(new Request('http://localhost/api/push/test', { method: 'POST', headers: { cookie: `sid=${viewer}`, origin: 'http://localhost' } }))).status).toBe(403);
    expect(((await (await GET(req('GET', other))).json()) as { configured: boolean }).configured).toBe(false);
    expect((await GET(req('GET', null))).status).toBe(401);
    expect((await GET(new Request('http://localhost/api/push/config', { headers: { cookie: 'op_sid=x' } }))).status).toBe(401);
  });

  it('删除后未配置', async () => {
    expect((await DELETE(req('DELETE', owner))).status).toBe(204);
    expect(((await (await GET(req('GET', owner))).json()) as { configured: boolean }).configured).toBe(false);
  });
});
