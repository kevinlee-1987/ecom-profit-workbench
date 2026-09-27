import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { resolveFeeRules } from '../../../src/profit/core/fee-rules.js';
import { feeRule, order } from '../../fixtures/profit/builders.js';

describe('resolveFeeRules（FR-004，data-model B1）', () => {
  const o = order({ storeId: 's1', categoryId: 'cat-home', orderedAt: '2026-09-15T00:00:00Z' });

  it('没有覆盖值时使用适配器默认值', () => {
    const rules = resolveFeeRules(o, [], PDD_FEE_DEFAULTS);
    expect(rules.get('TECH_SERVICE')?.origin).toBe('DEFAULT');
    expect(rules.get('TECH_SERVICE')?.value.toString()).toBe('0.006');
  });

  it('优先级：店铺 + 类目 > 店铺 > 类目 > 租户通用 > 适配器默认值', () => {
    const tenant = feeRule({ id: 'tenant', value: '0.001' });
    const category = feeRule({ id: 'category', categoryId: 'cat-home', value: '0.002' });
    const store = feeRule({ id: 'store', storeId: 's1', value: '0.003' });
    const both = feeRule({ id: 'both', storeId: 's1', categoryId: 'cat-home', value: '0.004' });

    expect(resolveFeeRules(o, [tenant], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('tenant');
    expect(resolveFeeRules(o, [tenant, category], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('category');
    expect(resolveFeeRules(o, [tenant, category, store], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('store');
    expect(resolveFeeRules(o, [tenant, category, store, both], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('both');
  });

  it('其他店铺、其他类目的覆盖值不生效', () => {
    const otherStore = feeRule({ id: 'otherStore', storeId: 's2' });
    const otherCategory = feeRule({ id: 'otherCat', categoryId: 'cat-food' });
    const rules = resolveFeeRules(o, [otherStore, otherCategory], PDD_FEE_DEFAULTS);
    expect(rules.get('TECH_SERVICE')?.origin).toBe('DEFAULT');
  });

  it('订单没有类目时，按类目的覆盖值不生效', () => {
    const noCat = order({ categoryId: null });
    const category = feeRule({ id: 'category', categoryId: 'cat-home' });
    expect(resolveFeeRules(noCat, [category], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.origin).toBe('DEFAULT');
  });

  it('同一级别按 effectiveFrom 取下单时刻已生效的最新一条', () => {
    const old = feeRule({ id: 'old', storeId: 's1', value: '0.005', effectiveFrom: '2026-08-01T00:00:00Z' });
    const newer = feeRule({ id: 'newer', storeId: 's1', value: '0.007', effectiveFrom: '2026-09-10T00:00:00Z' });
    const future = feeRule({ id: 'future', storeId: 's1', value: '0.009', effectiveFrom: '2026-10-01T00:00:00Z' });
    expect(resolveFeeRules(o, [old, newer, future], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('newer');
  });

  it('更具体的覆盖值还未生效时，退回到下一级', () => {
    const store = feeRule({ id: 'store', storeId: 's1', effectiveFrom: '2026-10-01T00:00:00Z' });
    const tenant = feeRule({ id: 'tenant', effectiveFrom: '2026-01-01T00:00:00Z' });
    expect(resolveFeeRules(o, [store, tenant], PDD_FEE_DEFAULTS).get('TECH_SERVICE')?.id).toBe('tenant');
  });

  it('三种平台费用分别解析', () => {
    const rules = resolveFeeRules(o, [feeRule({ id: 'ins', feeKind: 'SHIPPING_INSURANCE', method: 'FIXED_PER_ORDER', value: '0.35' })], PDD_FEE_DEFAULTS);
    expect(rules.get('SHIPPING_INSURANCE')?.id).toBe('ins');
    expect(rules.get('COMMISSION')?.origin).toBe('DEFAULT');
  });
});
