import { beforeAll, describe, expect, it } from 'vitest';

let POST: (r: Request) => Promise<Response>;

beforeAll(async () => {
  ({ POST } = await import('../../app/api/admin/ingest/reparse/route.js'));
});

const req = (body: unknown, token?: string) =>
  new Request('http://localhost/api/admin/ingest/reparse', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer admin:${token}` } : {}) },
  });

const BODY = { storeId: 'web-s1', kind: 'ORDER', from: '2026-09-01', to: '2026-09-30', reason: '接口测试' };

describe('POST /api/admin/ingest/reparse（003 T057）', () => {
  it('没有运营方身份或令牌错误 → 401；业务会话不能调用', async () => {
    expect((await POST(req(BODY))).status).toBe(401);
    expect((await POST(req(BODY, 'wrong-token-0123456789'))).status).toBe(401);
    const asSeller = new Request('http://localhost/api/admin/ingest/reparse', {
      method: 'POST',
      body: JSON.stringify(BODY),
      headers: { authorization: 'Bearer dev:webT1:u1' },
    });
    expect((await POST(asSeller)).status).toBe(401);
  });

  it('运营方令牌 → 202 返回任务号；未知店铺 404；带 tenantId 400', async () => {
    const token = 'test-admin-token-0123456789';
    const res = await POST(req(BODY, token));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ reparseJobId: 'reparse|web-s1|ORDER' });
    expect((await POST(req({ ...BODY, storeId: 'nope' }, token))).status).toBe(404);
    expect((await POST(req({ ...BODY, tenantId: 'webT1' }, token))).status).toBe(400);
  });
});
