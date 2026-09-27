import { beforeAll, describe, expect, it } from 'vitest';

type Handler = (r: Request) => Promise<Response>;
let CONFIG: Handler;
let REALTIME: Handler;
let ERRORS: Handler;
let ROUNDS: Handler;

beforeAll(async () => {
  ({ GET: CONFIG } = await import('../../app/api/extension/config/route.js'));
  ({ POST: REALTIME } = await import('../../app/api/ingest/promo-realtime/route.js'));
  ({ POST: ERRORS } = await import('../../app/api/extension/collect-errors/route.js'));
  ({ POST: ROUNDS } = await import('../../app/api/extension/sync-rounds/route.js'));
});

const auth = { authorization: 'Bearer dev:webT1:u1' };
const post = (url: string, body: string, headers: Record<string, string> = auth) =>
  new Request(`http://localhost${url}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });

describe('插件配套接口的 Route Handler（003 T066–T068）', () => {
  it('未登录一律 401', async () => {
    expect((await CONFIG(new Request('http://localhost/api/extension/config'))).status).toBe(401);
    expect((await REALTIME(post('/api/ingest/promo-realtime', '{}', {}))).status).toBe(401);
    expect((await ERRORS(post('/api/extension/collect-errors', '{}', {}))).status).toBe(401);
    expect((await ROUNDS(post('/api/extension/sync-rounds', '{}', {}))).status).toBe(401);
  });

  it('远程配置返回默认间隔', async () => {
    const res = await CONFIG(new Request('http://localhost/api/extension/config', { headers: auth }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ intervals: { realtimeMinutes: 15 } });
  });

  it('实时快照：204；超过 1 MB 413；非法 JSON 400', async () => {
    const body = {
      storeId: 'web-s1',
      platformStoreId: 'PDD-WEB-1',
      capturedAt: new Date().toISOString(),
      date: '2026-09-23',
      plans: [{ planId: 'PL1', planName: '计划一', planType: 'SEARCH', spend: '1.00', gmv: '2.00' }],
    };
    expect((await REALTIME(post('/api/ingest/promo-realtime', JSON.stringify(body)))).status).toBe(204);
    expect((await REALTIME(post('/api/ingest/promo-realtime', 'x'.repeat(1024 * 1024 + 1)))).status).toBe(413);
    expect((await REALTIME(post('/api/ingest/promo-realtime', '{"broken'))).status).toBe(400);
  });

  it('采集错误与同步轮次：204', async () => {
    const err = { storeId: 'web-s1', kind: 'ORDER', step: 'DOWNLOADING', code: 'NETWORK', pluginVersion: '0.3.0', adapterVersion: 'pdd-1', pageMarker: '/mms/api/x' };
    expect((await ERRORS(post('/api/extension/collect-errors', JSON.stringify(err)))).status).toBe(204);
    const round = {
      storeId: 'web-s1',
      roundId: `web-${Date.now()}`,
      purpose: 'MANUAL',
      pluginVersion: '0.3.0',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      items: [{ kind: 'ORDER', outcome: 'DONE' }],
    };
    expect((await ROUNDS(post('/api/extension/sync-rounds', JSON.stringify(round)))).status).toBe(204);
  });
});
