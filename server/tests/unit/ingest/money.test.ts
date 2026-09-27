import { describe, expect, it } from 'vitest';
import { parseMoney } from '../../../src/ingest/core/money.js';

describe('parseMoney（不变量 4）', () => {
  it('去掉千分位和「元」', () => {
    expect(parseMoney('1,234.50元').toFixed(2)).toBe('1234.50');
  });

  it('括号表示负数', () => {
    expect(parseMoney('(12.30)').toFixed(2)).toBe('-12.30');
    expect(parseMoney('（12.30）').toFixed(2)).toBe('-12.30');
  });

  it('全角数字和符号转成半角', () => {
    expect(parseMoney('１，２３４．５').toFixed(1)).toBe('1234.5');
    expect(parseMoney('－３').toFixed(0)).toBe('-3');
  });

  it('货币符号、空白、正号', () => {
    expect(parseMoney(' ¥ 88.00 ').toFixed(2)).toBe('88.00');
    expect(parseMoney('+5').toFixed(0)).toBe('5');
    expect(parseMoney('-0.01').toFixed(2)).toBe('-0.01');
  });

  it('精确表示，不经过浮点', () => {
    expect(parseMoney('0.1').plus(parseMoney('0.2')).toString()).toBe('0.3');
  });

  it('无法解析时抛错，不会返回 0', () => {
    for (const bad of ['', '  ', 'abc', '12.3.4', '--1', '1e5', '元']) {
      expect(() => parseMoney(bad), bad).toThrow('无法解析的金额');
    }
  });
});
