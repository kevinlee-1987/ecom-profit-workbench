import { describe, expect, it } from 'vitest';
import { decideRow, markDuplicates, type ExistingRecord, type ParsedRow } from '../../../src/costs/core/preview.js';
import { D } from '../../../src/shared/decimal.js';

const TODAY = '2026-09-27';
const row = (over: Partial<ParsedRow> = {}): ParsedRow => ({
  sheet: 'SKU',
  rowNumber: 2,
  key: { keyType: 'SKU_ID', keyValue: 'K1', storeId: 's1' },
  unitCost: D('20'),
  effectiveFrom: null,
  zeroCost: false,
  errors: [],
  productName: null,
  skuSpec: null,
  ...over,
});
const rec = (effectiveFrom: string, cost: string, id = `r-${effectiveFrom}`): ExistingRecord => ({ id, version: 3, unitCost: D(cost), effectiveFrom });

describe('导入预览的行判定（004 T019，research R3）', () => {
  it('FR-009：键没有任何成本 → NEW，适用全部历史（1970-01-01）', () => {
    expect(decideRow(row(), [], TODAY, 3)).toMatchObject({ action: 'NEW', dateRule: 'FIRST_ALL_HISTORY', resolvedFrom: '1970-01-01' });
  });

  it('FR-009：已有成本、没填日期、成本不同 → NEW，今天调价', () => {
    expect(decideRow(row({ unitCost: D('22') }), [rec('1970-01-01', '20')], TODAY, 3)).toMatchObject({
      action: 'NEW',
      dateRule: 'REPRICE_TODAY',
      resolvedFrom: TODAY,
    });
  });

  it('没填日期、成本与当前生效成本相同 → UNCHANGED（原样重新上传模板不会多出调价记录）', () => {
    const r = decideRow(row({ unitCost: D('20.0000') }), [rec('1970-01-01', '18'), rec('2026-09-01', '20')], TODAY, 3);
    expect(r).toMatchObject({ action: 'UNCHANGED', resolvedFrom: '2026-09-01' });
  });

  it('填了日期、与已有记录日期相同、成本不同 → CHANGED，带 targetVersion 和原成本；成本相同 → UNCHANGED', () => {
    const changed = decideRow(row({ effectiveFrom: '2026-09-01', unitCost: D('25') }), [rec('2026-09-01', '20', 'r1')], TODAY, 3);
    expect(changed).toMatchObject({ action: 'CHANGED', dateRule: 'EXPLICIT', targetRecordId: 'r1', targetVersion: 3 });
    expect(changed.previousUnitCost?.toString()).toBe('20');
    expect(decideRow(row({ effectiveFrom: '2026-09-01' }), [rec('2026-09-01', '20')], TODAY, 3).action).toBe('UNCHANGED');
  });

  it('填了新日期 → NEW（EXPLICIT）；今天已有记录时按今天调价的行为 CHANGED', () => {
    expect(decideRow(row({ effectiveFrom: '2026-10-01' }), [rec('2026-09-01', '20')], TODAY, 3)).toMatchObject({ action: 'NEW', dateRule: 'EXPLICIT' });
    expect(decideRow(row({ unitCost: D('30') }), [rec('1970-01-01', '20'), rec(TODAY, '25', 'rt')], TODAY, 3)).toMatchObject({
      action: 'CHANGED',
      targetRecordId: 'rt',
    });
  });

  it('有错误 → ERROR；成本为 0 → ZERO_COST 警告；共用成本有变化 → AFFECTS_STORES', () => {
    const err = decideRow(row({ unitCost: null, errors: [{ field: '单件成本', code: 'COST_NEGATIVE', message: 'x' }] }), [], TODAY, 3);
    expect(err.action).toBe('ERROR');
    expect(decideRow(row({ unitCost: D('0'), zeroCost: true }), [], TODAY, 3).warnings.map((w) => w.code)).toEqual(['ZERO_COST']);
    const shared = decideRow(row({ key: { keyType: 'MERCHANT_CODE', keyValue: 'MC', storeId: null } }), [], TODAY, 3);
    expect(shared.warnings).toEqual([{ code: 'AFFECTS_STORES', n: 3, message: '这是多店共用成本，将影响 3 个店铺' }]);
    const sharedSame = decideRow(row({ key: { keyType: 'MERCHANT_CODE', keyValue: 'MC', storeId: null } }), [rec('1970-01-01', '20')], TODAY, 3);
    expect(sharedSame.warnings).toEqual([]);
  });

  it('文件中同键、同范围、同日期重复 → 这些行都是 DUPLICATE_IN_FILE；不同范围不算重复', () => {
    const a = decideRow(row({ rowNumber: 2 }), [], TODAY, 3);
    const b = decideRow(row({ rowNumber: 5, unitCost: D('21') }), [], TODAY, 3);
    const c = decideRow(row({ rowNumber: 6, key: { keyType: 'SKU_ID', keyValue: 'K1', storeId: 's2' } }), [], TODAY, 3);
    const out = markDuplicates([a, b, c]);
    expect(out.map((r) => r.action)).toEqual(['ERROR', 'ERROR', 'NEW']);
    expect(out[1]?.errors[0]).toMatchObject({ code: 'DUPLICATE_IN_FILE', message: expect.stringContaining('第 5 行『生效日期』') });
  });
});
