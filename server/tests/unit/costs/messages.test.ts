import { describe, expect, it } from 'vitest';
import { errorMessage, warningMessage } from '../../../src/costs/core/messages.js';
import { ERROR_CODES, WARNING_CODES } from '../../../src/costs/core/types.js';

describe('卖家可读的错误与警告（004 SC-006）', () => {
  it('每个错误码都有带行号和列名的中文说明', () => {
    for (const code of ERROR_CODES) {
      const m = errorMessage(12, '单件成本', code);
      expect(m.startsWith('第 12 行『单件成本』：'), code).toBe(true);
      expect(m.length, code).toBeGreaterThan('第 12 行『单件成本』：'.length + 2);
      expect(m, code).not.toContain(code);
    }
    expect(errorMessage(12, '单件成本', 'COST_NEGATIVE')).toBe('第 12 行『单件成本』：不能为负数');
    expect(errorMessage(3, '商品ID', 'KEY_EMPTY')).toBe('第 3 行『商品ID』：商品ID 不能为空');
  });

  it('每个警告都有中文说明', () => {
    for (const code of WARNING_CODES) expect(warningMessage(code, 3), code).not.toContain(code);
    expect(warningMessage('AFFECTS_STORES', 3)).toBe('这是多店共用成本，将影响 3 个店铺');
  });
});
