import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const auth = (tenant = 'webT1') => ({ authorization: `Bearer dev:${tenant}:u1` });

function form(fields: Record<string, string>, content: string, name = 'orders.csv'): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([content], { type: 'text/csv' }), name);
  return fd;
}

const FIELDS = {
  storeId: 'web-s1',
  kind: 'ORDER',
  rangeFrom: '2026-09-19',
  rangeTo: '2026-09-19',
  downloadedAt: '2026-09-20T01:00:00+08:00',
  platformStoreId: 'PDD-WEB-1',
  pluginVersion: '0.1.0',
};

let POST: (r: Request) => Promise<Response>;
let GET_BATCH: (r: Request, ctx: { params: Promise<{ batchId: string }> }) => Promise<Response>;

beforeAll(async () => {
  process.env.INCOMING_DIR = await mkdtemp(join(tmpdir(), 'web-incoming-'));
  ({ POST } = await import('../../app/api/ingest/uploads/route.js'));
  ({ GET: GET_BATCH } = await import('../../app/api/ingest/batches/[batchId]/route.js'));
});

const req = (body: FormData, headers: Record<string, string> = auth()) =>
  new Request('http://localhost/api/ingest/uploads', { method: 'POST', body, headers });

describe('POST /api/ingest/uploads（003 T022）', () => {
  it('未登录 → 401', async () => {
    const res = await POST(req(form(FIELDS, 'x'), {}));
    expect(res.status).toBe(401);
  });

  it('流式解析 multipart，返回 202 和批次号；批次接口可以查到，其他租户查不到', async () => {
    const content = `订单编号,商品编号\nA${Date.now()},P1\n`;
    const res = await POST(req(form(FIELDS, content)));
    expect(res.status).toBe(202);
    const body = (await res.json()) as { batchId: string; status: string };
    expect(body.status).toBe('RECEIVED');

    const ctx = { params: Promise.resolve({ batchId: body.batchId }) };
    const mine = await GET_BATCH(new Request(`http://localhost/api/ingest/batches/${body.batchId}`, { headers: auth() }), ctx);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toMatchObject({ status: 'RECEIVED', sellerMessage: '订单报表正在处理' });

    const other = await GET_BATCH(new Request(`http://localhost/api/ingest/batches/${body.batchId}`, { headers: auth('webT2') }), ctx);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: { code: 'NOT_FOUND', message: '不存在' } });
  });

  it('其他租户的店铺 → 404；字段缺失 → 400；没有文件 → 400', async () => {
    expect((await POST(req(form(FIELDS, 'x'), auth('webT2')))).status).toBe(404);
    const { downloadedAt: _omit, ...missing } = FIELDS;
    expect((await POST(req(form(missing, 'x')))).status).toBe(400);
    const noFile = new FormData();
    noFile.append('storeId', 'web-s1');
    expect((await POST(req(noFile))).status).toBe(400);
  });

  it('文件超过上限 → 413', async () => {
    const res = await POST(req(form(FIELDS, 'x'.repeat(1.5 * 1024 * 1024))));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'FILE_TOO_LARGE' } });
  });
});
