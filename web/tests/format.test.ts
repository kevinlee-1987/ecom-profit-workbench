import { describe, expect, it } from 'vitest';
import { pctToRatio, ratioToPct } from '../lib/format.js';

describe('百分比与比率换算（字符串，不经过浮点）', () => {
  it('百分比 → 比率', () => {
    expect(pctToRatio('80')).toBe('0.80');
    expect(pctToRatio('33.3')).toBe('0.333');
    expect(pctToRatio('100')).toBe('1.00');
    expect(pctToRatio('0')).toBe('0.00');
    expect(pctToRatio('5')).toBe('0.05');
    expect(pctToRatio('八十')).toBeNull();
    expect(pctToRatio('-1')).toBeNull();
  });
  it('比率 → 百分比', () => {
    expect(ratioToPct('0.8000')).toBe('80');
    expect(ratioToPct('0.3330')).toBe('33.3');
    expect(ratioToPct('1.00000000')).toBe('100');
    expect(ratioToPct('0.05')).toBe('5');
    expect(ratioToPct(null)).toBe('');
  });
});
