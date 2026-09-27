import { describe, expect, it } from 'vitest';
import { decide } from '../../../src/ingest/core/decide.js';

describe('decide（不变量 3）', () => {
  it('阈值 1%', () => {
    expect(decide(1000, 10)).toBe('PARTIAL');
    expect(decide(1000, 11)).toBe('FORMAT_MISMATCH');
    expect(decide(1000, 0)).toBe('SUCCEEDED');
  });

  it('空报表为成功', () => {
    expect(decide(0, 0)).toBe('SUCCEEDED');
  });

  it('错误行占 0.5% → PARTIAL，占 2% → FORMAT_MISMATCH', () => {
    expect(decide(1000, 5)).toBe('PARTIAL');
    expect(decide(1000, 20)).toBe('FORMAT_MISMATCH');
  });

  it('行数很少时，1 条错误也可能超过 1%', () => {
    expect(decide(50, 1)).toBe('FORMAT_MISMATCH');
    expect(decide(100, 1)).toBe('PARTIAL');
  });
});
