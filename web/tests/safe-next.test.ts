import { describe, expect, it } from 'vitest';
import { safeNext } from '../lib/safe-next.js';

const O = 'https://app.example.com';

describe('登录后跳转只允许本站路径', () => {
  it('站内路径原样保留（含查询串）', () => {
    expect(safeNext('/dashboard/products?stores=a', O)).toBe('/dashboard/products?stores=a');
    expect(safeNext('/extension/connect?ext=abc', O)).toBe('/extension/connect?ext=abc');
  });

  it('外站、协议相对、反斜杠和控制字符绕过一律回到看板', () => {
    for (const bad of [null, '', 'https://evil.com', '//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', 'javascript:alert(1)', '\\\\evil.com']) {
      expect(safeNext(bad, O)).toBe('/dashboard');
    }
  });
});
