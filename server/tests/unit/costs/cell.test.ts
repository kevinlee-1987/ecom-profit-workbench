import { describe, expect, it } from 'vitest';
import { parseEffectiveDate, parseUnitCost } from '../../../src/costs/core/cell.js';

describe('单件成本解析（004 research R11）', () => {
  it('去掉「元」「元/件」「每件」、千分位和全角', () => {
    for (const [raw, v] of [['20', '20'], ['20.5元', '20.5'], ['1,234.5 元/件', '1234.5'], ['每件 ３０', '30'], ['12元／件', '12']] as const) {
      const r = parseUnitCost(raw);
      expect(r.ok && r.value.toString(), raw).toBe(v);
    }
  });
  it('负数 COST_NEGATIVE；无法解析、小数超过 4 位 COST_INVALID；0 给出警告', () => {
    expect(parseUnitCost('-1')).toEqual({ ok: false, code: 'COST_NEGATIVE' });
    expect(parseUnitCost('(3.00)')).toEqual({ ok: false, code: 'COST_NEGATIVE' });
    expect(parseUnitCost('二十')).toEqual({ ok: false, code: 'COST_INVALID' });
    expect(parseUnitCost('1.23456')).toEqual({ ok: false, code: 'COST_INVALID' });
    const z = parseUnitCost('0');
    expect(z.ok && z.zero).toBe(true);
  });
});

describe('生效日期解析', () => {
  it('YYYY-MM-DD、YYYY/M/D、Excel 日期单元格、Excel 序列号', () => {
    expect(parseEffectiveDate('2026-09-01')).toEqual({ ok: true, value: '2026-09-01' });
    expect(parseEffectiveDate('2026/9/1')).toEqual({ ok: true, value: '2026-09-01' });
    expect(parseEffectiveDate('2026-09-01 00:00:00')).toEqual({ ok: true, value: '2026-09-01' });
    expect(parseEffectiveDate('46266')).toEqual({ ok: true, value: '2026-09-01' });
  });
  it('其他格式和不存在的日期为 DATE_INVALID', () => {
    for (const raw of ['9月1日', '2026-02-30', '20260901', '2026-13-01', '1969-12-31']) {
      expect(parseEffectiveDate(raw), raw).toEqual({ ok: false, code: 'DATE_INVALID' });
    }
  });
});
