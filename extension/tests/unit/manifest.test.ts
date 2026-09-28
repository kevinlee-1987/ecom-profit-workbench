import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));

function build(mode: 'production' | 'e2e'): Record<string, unknown> {
  const env = { ...process.env, VITE_API_ORIGIN: mode === 'production' ? 'https://app.example.com' : '' };
  execFileSync(process.execPath, [fileURLToPath(new URL('../../node_modules/wxt/bin/wxt.mjs', import.meta.url)), 'build', '--mode', mode], { cwd: root, env, stdio: 'pipe' });
  const dir = mode === 'production' ? 'chrome-mv3' : 'chrome-mv3-e2e';
  return JSON.parse(readFileSync(`${root}/build/${dir}/manifest.json`, 'utf8')) as Record<string, unknown>;
}

/** 002 T002：权限最小化（FR-020、research R12），读取构建出的 manifest 断言 */
describe('manifest', () => {
  it('生产构建：权限只有 storage、alarms、scripting；host 只有本产品服务端（拼多多域名等 M0）；不带固定 key', () => {
    const m = build('production');
    expect(m['permissions']).toEqual(['storage', 'alarms', 'scripting']);
    expect(m['host_permissions']).toEqual(['https://app.example.com/*']);
    expect(m['externally_connectable']).toEqual({ matches: ['https://app.example.com/*'] });
    expect(m['minimum_chrome_version']).toBe('116');
    expect(m).not.toHaveProperty('key');
    const all = JSON.stringify(m);
    for (const p of ['downloads', 'tabs"', 'cookies', 'notifications', '<all_urls>', 'optional_permissions', 'content_scripts']) expect(all).not.toContain(p);
  }, 60_000);

  it('e2e 构建：另加模拟后台；带固定 key（插件 ID 固定，服务端白名单要登记）', () => {
    const m = build('e2e');
    expect(m['permissions']).toEqual(['storage', 'alarms', 'scripting']);
    expect(m['host_permissions']).toEqual(['http://localhost:3299/*', 'http://localhost:3298/*', 'http://localhost:3100/*']);
    expect(m['externally_connectable']).toEqual({ matches: ['http://localhost:3100/*'] });
    expect(typeof m['key']).toBe('string');
  }, 60_000);
});
