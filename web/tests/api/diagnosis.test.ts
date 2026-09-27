import { randomInt, randomUUID } from 'node:crypto';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { bindStore } from '@pdd-profit/server/tenancy/store.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { GET as getRun } from '../../app/api/diagnosis/runs/[runId]/route.js';
import { POST as intent } from '../../app/api/diagnosis/intent/route.js';
import { GET as listRuns, POST as startRun } from '../../app/api/diagnosis/runs/route.js';
import { authDeps } from '../../lib/deps.js';

/** 体检接口（007 T028，contracts/http-api.md 第 1、3 节） */
type T = { sid: string; store: string; tenantId: string };
let a: T;
let b: T;

async function tenant(): Promise<T> {
  const deps = authDeps();
  const phone = `134${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  const r = await completeLogin(deps, { phone, hash: phoneHash(phone, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 't' });
  const tenantId = r.activeTenantId ?? '';
  const { storeId } = await bindStore({ db: deps.db, redis: deps.redis }, { scope: { tenantId }, userId: r.user.id, role: 'OWNER', via: 'session' }, { platform: 'PDD', platformStoreId: `PDD-${randomUUID().slice(0, 8)}`, storeName: '体检店' });
  return { sid: (await createSession(deps.db, { userId: r.user.id, activeTenantId: tenantId, ip: null, userAgent: 't' })).token, store: storeId, tenantId };
}

const req = (path: string, cookie: string | null, body?: unknown) =>
  new Request(`http://localhost${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookie ? { cookie } : {}), origin: 'http://localhost', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (runId: string) => ({ params: Promise.resolve({ runId }) });

beforeAll(async () => {
  a = await tenant();
  b = await tenant();
}, 60_000);

describe('体检接口（007）', () => {
  it('发起 → 202；再次发起返回同一个体检（existing）；历史列表与详情（进行中只有状态）；详情不含代号表和校验日志', async () => {
    const r1 = await startRun(req('/api/diagnosis/runs', `sid=${a.sid}`, { storeIds: [a.store], days: 7 }));
    expect(r1.status).toBe(202);
    const { runId } = (await r1.json()) as { runId: string };
    const r2 = await startRun(req('/api/diagnosis/runs', `sid=${a.sid}`, { storeIds: 'all', days: 7 }));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ runId, status: 'QUEUED', existing: true });
    const list = (await (await listRuns(req('/api/diagnosis/runs', `sid=${a.sid}`))).json()) as { items: Array<{ runId: string; storeNames: string[] }> };
    expect(list.items[0]).toMatchObject({ runId, storeNames: ['体检店'] });
    const detail = await getRun(req(`/api/diagnosis/runs/${runId}`, `sid=${a.sid}`), params(runId));
    const text = await detail.text();
    expect(JSON.parse(text)).toMatchObject({ runId, status: 'QUEUED' });
    expect(text).not.toMatch(/aliasMap|validationLog/);
  });

  it('负向：其他租户的 runId 404 且与不存在的逐字节一致；其他租户的店铺 404；统计期非法 400；运营方会话、未登录 401', async () => {
    const own = (await (await listRuns(req('/api/diagnosis/runs', `sid=${a.sid}`))).json()) as { items: Array<{ runId: string }> };
    const runId = own.items[0]?.runId as string;
    const foreign = await getRun(req(`/api/diagnosis/runs/${runId}`, `sid=${b.sid}`), params(runId));
    const missing = await getRun(req('/api/diagnosis/runs/nope', `sid=${b.sid}`), params('nope'));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await missing.text());
    expect((await startRun(req('/api/diagnosis/runs', `sid=${b.sid}`, { storeIds: [a.store], days: 7 }))).status).toBe(404);
    expect((await startRun(req('/api/diagnosis/runs', `sid=${b.sid}`, { storeIds: 'all', days: 14 }))).status).toBe(400);
    for (const cookie of ['op_sid=x', null]) {
      expect((await startRun(req('/api/diagnosis/runs', cookie, { storeIds: 'all', days: 7 }))).status).toBe(401);
      expect((await listRuns(req('/api/diagnosis/runs', cookie))).status).toBe(401);
    }
  });

  it('意图：非体检意图返回固定回复；体检意图等同于发起 7 天体检；超过 200 字 400', async () => {
    expect(await (await intent(req('/api/diagnosis/intent', `sid=${b.sid}`, { text: '昨天卖了多少' }))).json()).toEqual({ reply: '问数助手将在后续版本提供，目前支持一键体检' });
    const r = await intent(req('/api/diagnosis/intent', `sid=${b.sid}`, { text: '帮我体检一下', storeIds: 'all' }));
    expect(r.status).toBe(202);
    expect((await intent(req('/api/diagnosis/intent', `sid=${b.sid}`, { text: '啊'.repeat(201) }))).status).toBe(400);
  });
});
