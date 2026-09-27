import { describe, expect, it } from 'vitest';
import { buildCostChangedEvent } from '../../../src/costs/core/affected-range.js';

const sku = { keyType: 'SKU_ID' as const, keyValue: 'K1', storeId: 's1' };
const shared = { keyType: 'MERCHANT_CODE' as const, keyValue: 'MC', storeId: null };

describe('cost.changed 的受影响日期（004 contracts/events.md）', () => {
  it('新增取新日期；修正取新旧较早者；删除取原日期；整批取最小值', () => {
    expect(buildCostChangedEvent([{ key: sku, after: '2026-09-10' }])).toEqual({ storeId: 's1', keys: [sku], effectiveFrom: '2026-09-10' });
    expect(buildCostChangedEvent([{ key: sku, before: '2026-09-10', after: '2026-09-20' }])?.effectiveFrom).toBe('2026-09-10');
    expect(buildCostChangedEvent([{ key: sku, before: '2026-09-20', after: '2026-09-05' }])?.effectiveFrom).toBe('2026-09-05');
    expect(buildCostChangedEvent([{ key: sku, before: '2026-08-01' }])?.effectiveFrom).toBe('2026-08-01');
    expect(buildCostChangedEvent([{ key: sku, after: '2026-09-10' }, { key: sku, after: '1970-01-01' }])).toEqual({
      storeId: 's1',
      keys: [sku],
      effectiveFrom: '1970-01-01',
    });
  });
  it('有共用记录时不填 storeId，共用键不带 storeId；没有变更返回 null', () => {
    expect(buildCostChangedEvent([{ key: sku, after: '2026-09-10' }, { key: shared, after: '2026-09-11' }])).toEqual({
      keys: [sku, { keyType: 'MERCHANT_CODE', keyValue: 'MC' }],
      effectiveFrom: '2026-09-10',
    });
    expect(buildCostChangedEvent([])).toBeNull();
  });
});
