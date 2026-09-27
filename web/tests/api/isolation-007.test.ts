import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 007 T050：扫描 app/api/diagnosis/** 和 app/api/push/** 的全部路由，每个方法都要在 CASES 中登记，
 * 然后对每个执行负向清单：未登录、运营方会话 → 401。（跨租户的 runId 404、VIEWER 403、响应不含 Webhook 地址见 diagnosis.test.ts、push.test.ts）
 */
const API = join(import.meta.dirname, '..', '..', 'app', 'api');
type Handler = (req: Request, ctx?: unknown) => Promise<Response>;
const METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name)] : []));
}
const files = [...routeFiles(join(API, 'diagnosis')), ...routeFiles(join(API, 'push'))];

const CASES: Record<string, { body?: unknown; params?: Record<string, string> }> = {
  'GET diagnosis/runs': {},
  'POST diagnosis/runs': { body: { storeIds: 'all', days: 7 } },
  'GET diagnosis/runs/[runId]': { params: { runId: 'x' } },
  'POST diagnosis/intent': { body: { text: '帮我体检' } },
  'GET push/config': {},
  'PUT push/config': { body: { enabled: { daily: false } } },
  'DELETE push/config': {},
  'POST push/test': { body: {} },
};

describe('体检与推送接口的隔离扫描（007 T050）', () => {
  it('每个路由方法都登记了参数；未登录、运营方会话一律 401', async () => {
    const found: Array<{ key: string; fn: Handler }> = [];
    for (const f of files) {
      const mod = (await import(f)) as Partial<Record<(typeof METHODS)[number], Handler>>;
      const path = relative(API, f).split(sep).slice(0, -1).join('/');
      for (const m of METHODS) if (mod[m]) found.push({ key: `${m} ${path}`, fn: mod[m] as Handler });
    }
    expect(found.map((x) => x.key).filter((k) => !(k in CASES))).toEqual([]);
    expect(Object.keys(CASES).filter((k) => !found.some((x) => x.key === k))).toEqual([]);
    for (const { key, fn } of found) {
      const c = CASES[key] ?? {};
      const [method] = key.split(' ') as [string];
      for (const cookie of [null, 'op_sid=anything']) {
        const req = new Request(`http://localhost/api/${key.split(' ')[1]}`, {
          method,
          headers: { ...(cookie ? { cookie } : {}), origin: 'http://localhost', 'content-type': 'application/json' },
          ...(c.body === undefined ? {} : { body: JSON.stringify(c.body) }),
        });
        expect({ key, cookie, status: (await fn(req, { params: Promise.resolve(c.params ?? {}) })).status }).toEqual({ key, cookie, status: 401 });
      }
    }
  });
});
