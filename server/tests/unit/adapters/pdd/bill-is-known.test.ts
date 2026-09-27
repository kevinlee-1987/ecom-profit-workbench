import { describe, expect, it } from 'vitest';
import { isKnown } from '../../../../src/adapters/pdd/bill-type-map.js';

describe('账单类型是否已映射（003 T042，占位【M0 校准】）', () => {
  it('已映射的类型为 true，未知类型为 false', () => {
    expect(isKnown(' 技术服务费 ')).toBe(true);
    expect(isKnown('某种新费用')).toBe(false);
  });
});
