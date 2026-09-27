import { describe, expect, it } from 'vitest';
import { detectHeader, idColumnIndexes } from '../../../src/ingest/core/header.js';
import { TEST_SPEC } from '../../fixtures/ingest/test-spec.js';

const HEADER = ['订单编号', '商品编号', '金额（元）', '数量', '下单时间', '备注'];

describe('detectHeader（不变量 1）', () => {
  it('跳过说明行，在前 20 行中找到表头；全角括号与首尾空格不影响匹配', () => {
    const rows = [
      ['导出时间：2026-09-20 08:00:00'],
      ['说明：仅供测试'],
      [' 订单编号 ', ...HEADER.slice(1)],
      ['A1', 'P1', '10', '1', '2026-09-19 10:00:00', ''],
    ];
    const r = detectHeader(rows, TEST_SPEC);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.headerIndex).toBe(2);
    expect(r.missing).toEqual([]);
    expect(r.columnMap.get('amount')).toBe(2);
    expect(r.columnMap.get('remark')).toBe(5);
  });

  it('缺少部分必需列（但命中至少一半）时仍然 found，missing 列出缺失列', () => {
    const r = detectHeader([['订单编号', '商品编号', '数量', '新列A']], TEST_SPEC);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.missing).toEqual(['amount', 'orderedAt']);
    expect(r.unknown).toEqual(['新列A']);
  });

  it('命中不足一半时 found = false', () => {
    expect(detectHeader([['订单编号', '别的列'], ['A', 'B']], TEST_SPEC).found).toBe(false);
  });

  it('超过前 20 行的表头找不到', () => {
    const rows = [...Array.from({ length: 20 }, () => ['说明']), HEADER];
    expect(detectHeader(rows, TEST_SPEC).found).toBe(false);
  });

  it('多行都命中时取命中最多的一行', () => {
    const r = detectHeader([['订单编号', '商品编号', '数量'], HEADER], TEST_SPEC);
    expect(r.found && r.headerIndex).toBe(1);
  });

  it('识别 ID 类列的位置', () => {
    const r = detectHeader([HEADER], TEST_SPEC);
    if (!r.found) throw new Error('应当找到表头');
    expect([...idColumnIndexes(TEST_SPEC, r.columnMap)].sort()).toEqual([0, 1]);
  });
});
