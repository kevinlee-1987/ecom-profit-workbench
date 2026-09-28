import { describe, expect, it } from 'vitest';
import { maskSecret } from '../../../src/admin-config/mask.js';

/** 008 T005：模型密钥脱敏（spec Assumptions） */
describe('maskSecret', () => {
  it('首尾各保留 4 位，中间 ****', () => {
    expect(maskSecret('sk-1a2b3c4d5e6f9f0e')).toBe('sk-1****9f0e');
    expect(maskSecret('  abcdefghijkl  ')).toBe('abcd****ijkl');
  });

  it('少于 12 位时只显示「已设置」，不泄露任何字符', () => {
    expect(maskSecret('abcdefghijk')).toBe('已设置');
    expect(maskSecret('')).toBe('已设置');
  });
});
