import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 看板只读（006 T058、FR-005、宪章原则 I）：页面和组件中没有写请求、没有 Server Action、没有指向拼多多后台的链接；
 * systemDashboardScope（worker 专用，007）不能被任何 web 代码引用。
 */
const ROOT = join(import.meta.dirname, '..');
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
}
const dashboard = [...files(join(ROOT, 'app', '(app)', 'dashboard')), ...files(join(ROOT, 'components', 'dashboard'))];

describe('看板只读（006 T058）', () => {
  it('没有写请求、Server Action 或拼多多后台链接', () => {
    const bad = dashboard.filter((f) => {
      const s = readFileSync(f, 'utf8');
      return /method:\s*['"](POST|PUT|PATCH|DELETE)['"]/.test(s) || /['"]use server['"]/.test(s) || /pinduoduo\.com|yangkeduo\.com/.test(s);
    });
    expect(bad).toEqual([]);
  });

  it('web 代码不引用 systemDashboardScope / openSystemDashboard', () => {
    const all = [...files(join(ROOT, 'app')), ...files(join(ROOT, 'lib')), ...files(join(ROOT, 'components'))];
    expect(all.filter((f) => /systemDashboardScope|openSystemDashboard/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
