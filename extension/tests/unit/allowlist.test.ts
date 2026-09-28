import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MOCK_ORIGIN, mockAllowlist } from '../../src/adapters/mock';
import { MOCK_TAOBAO_ORIGIN, mockTaobaoAllowlist } from '../../src/adapters/mock-taobao';
import { ADAPTER_HOSTS } from '../../src/adapters/hosts';
import { isAllowed } from '../../src/core/transport';

const ADAPTERS = fileURLToPath(new URL('../../src/adapters', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

/** 各测试适配器：目录、模拟后台地址、允许清单；scopes 为地址模板里 `${scope}` 可能的取值（009：淘宝的卖家中心和阿里妈妈） */
const MOCKS = [
  { dir: 'mock', origin: MOCK_ORIGIN, allow: mockAllowlist(), scopes: [] as string[] },
  { dir: 'mock-taobao', origin: MOCK_TAOBAO_ORIGIN, allow: mockTaobaoAllowlist(), scopes: ['seller', 'alimama'] },
];

/** 适配器源码中出现的所有接口地址：`${ORIGIN}/path` 模板和 http(s):// 字面量；路径里的变量换成一个合法的标识 */
function urlsIn(src: string, origin: string, scopes: readonly string[]): Array<{ method: 'GET' | 'POST'; url: string; path: string }> {
  const out: Array<{ method: 'GET' | 'POST'; url: string; path: string }> = [];
  // 找每个 { method: 'X', url: `...` } 请求（适配器只能用这种写法发请求，经过 transport）
  for (const m of src.matchAll(/method:\s*'(GET|POST)',\s*url:\s*`([^`]+)`/g)) {
    const raw = (m[2] ?? '').replace(/\$\{MOCK(_TAOBAO)?_ORIGIN\}/g, origin);
    for (const scope of raw.includes('${scope}') ? scopes : ['']) {
      const url = raw.replaceAll('${scope}', scope).replace(/\$\{[^}]+\}/g, 'abc-123');
      out.push({ method: m[1] as 'GET' | 'POST', url, path: new URL(url).pathname });
    }
  }
  return out;
}

/** 看上去会改变店铺状态的接口路径（FR-008）：出现就不允许 */
const WRITE_LIKE = /(update|delete|remove|modify|edit|save|set|create(?!-?export)|price|bid|pause|stop|enable|disable|submit)/i;

/** 002 T039：允许调用的接口清单（FR-008、FR-020、contracts/platform-adapter.md 约束 1、2） */
describe('适配器允许调用的接口', () => {
  const sources = files(ADAPTERS).map((f) => ({ f, src: readFileSync(f, 'utf8') }));

  it('适配器源码中发出的每个请求都在允许清单中，并且不是写入类接口', () => {
    for (const mock of MOCKS) {
      const found = files(join(ADAPTERS, mock.dir)).flatMap((f) => urlsIn(readFileSync(f, 'utf8'), mock.origin, mock.scopes));
      expect(found.length).toBeGreaterThan(0);
      for (const r of found) {
        expect({ req: `${r.method} ${r.url}`, allowed: isAllowed(r, mock.allow) }).toEqual({ req: `${r.method} ${r.url}`, allowed: true });
        expect(r.path).not.toMatch(WRITE_LIKE);
      }
    }
  });

  it('允许清单本身只有读取和发起导出两类，且都不是写入类路径', () => {
    for (const rule of MOCKS.flatMap((m) => m.allow)) {
      expect(['READ', 'EXPORT']).toContain(rule.purpose);
      expect(rule.url.source).not.toMatch(WRITE_LIKE);
      if (rule.method === 'POST') expect(rule.purpose).toBe('EXPORT');
    }
  });

  it('适配器访问的域名都在 host_permissions 中：生产构建只有 hosts.ts 登记的平台域名（拼多多等 M0），测试适配器只访问模拟后台', () => {
    const origins = new Set(sources.flatMap(({ src }) => [...src.matchAll(/https?:\/\/[A-Za-z0-9.-]+(:\d+)?/g)].map((m) => m[0])));
    const hostOk = (o: string) => MOCKS.some((m) => m.origin === o) || ADAPTER_HOSTS.some((h) => h.startsWith(`${o}/`));
    for (const o of origins) expect({ origin: o, ok: hostOk(o) }).toEqual({ origin: o, ok: true });
    for (const h of ADAPTER_HOSTS) expect(h).not.toContain('<all_urls>');
  });

  it('适配器不直接调用 fetch（必须经过 transport，才能统一核对允许清单）', () => {
    for (const { f, src } of sources) expect({ f, direct: /\bfetch\s*\(/.test(src) }).toEqual({ f, direct: false });
  });
});
