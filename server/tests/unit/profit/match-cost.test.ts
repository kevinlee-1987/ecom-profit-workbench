import { describe, expect, it } from 'vitest';
import { matchCost } from '../../../src/profit/core/match-cost.js';
import { cost, order } from '../../fixtures/profit/builders.js';

describe('matchCost（FR-002）', () => {
  it('US1-2：成本 9/10 从 20 改为 22，9/5 的订单取 20，9/15 的订单取 22', () => {
    const costs = [
      cost({ id: 'c20', unitCost: '20', effectiveFrom: '2026-09-01T00:00:00Z' }),
      cost({ id: 'c22', unitCost: '22', effectiveFrom: '2026-09-10T00:00:00Z' }),
    ];
    expect(matchCost(order({ orderedAt: '2026-09-05T08:00:00Z' }), costs)?.id).toBe('c20');
    expect(matchCost(order({ orderedAt: '2026-09-15T08:00:00Z' }), costs)?.id).toBe('c22');
  });

  it('US1-4：同一 SKU 同时有商家编码和 SKU ID 两条记录时，以商家编码为准', () => {
    const costs = [
      cost({ id: 'bySku', storeId: 's1', keyType: 'SKU_ID', keyValue: 'k1', unitCost: '18' }),
      cost({ id: 'byCode', keyType: 'MERCHANT_CODE', keyValue: 'MC-1', unitCost: '20' }),
    ];
    expect(matchCost(order(), costs)?.id).toBe('byCode');
  });

  it('009 FR-025：商家编码跨平台通用：拼多多店和淘宝店的订单都匹配到同一条共用成本，按生效日期取值', () => {
    const costs = [
      cost({ id: 'c20', storeId: null, keyType: 'MERCHANT_CODE', keyValue: 'MC-1', unitCost: '20', effectiveFrom: '2026-09-01T00:00:00Z' }),
      cost({ id: 'c22', storeId: null, keyType: 'MERCHANT_CODE', keyValue: 'MC-1', unitCost: '22', effectiveFrom: '2026-09-10T00:00:00Z' }),
    ];
    const pdd = (at: string) => order({ storeId: 's1', platform: 'PDD', skuId: 'pdd-k', productId: 'pdd-p', orderedAt: at });
    const tb = (at: string) => order({ storeId: 's2', platform: 'TAOBAO', skuId: 'tb-k', productId: 'tb-p', orderedAt: at });
    expect([matchCost(pdd('2026-09-05T08:00:00Z'), costs)?.id, matchCost(tb('2026-09-05T08:00:00Z'), costs)?.id]).toEqual(['c20', 'c20']);
    expect([matchCost(pdd('2026-09-15T08:00:00Z'), costs)?.id, matchCost(tb('2026-09-15T08:00:00Z'), costs)?.id]).toEqual(['c22', 'c22']);
  });

  it('SKU ID 优先于商品 ID', () => {
    const costs = [
      cost({ id: 'byProduct', storeId: 's1', keyType: 'PRODUCT_ID', keyValue: 'p1' }),
      cost({ id: 'bySku', storeId: 's1', keyType: 'SKU_ID', keyValue: 'k1' }),
    ];
    expect(matchCost(order({ merchantCode: null }), costs)?.id).toBe('bySku');
  });

  it('只有商品级成本时，该商品下所有 SKU 都匹配到它', () => {
    const costs = [cost({ id: 'byProduct', storeId: 's1', keyType: 'PRODUCT_ID', keyValue: 'p1' })];
    expect(matchCost(order({ merchantCode: null, skuId: 'k1' }), costs)?.id).toBe('byProduct');
    expect(matchCost(order({ merchantCode: null, skuId: 'k2' }), costs)?.id).toBe('byProduct');
  });

  it('同一个键下店铺级成本优先于跨店通用成本', () => {
    const costs = [
      cost({ id: 'shared', storeId: null, unitCost: '20', effectiveFrom: '2026-09-12T00:00:00Z' }),
      cost({ id: 'store', storeId: 's1', unitCost: '19', effectiveFrom: '2026-09-01T00:00:00Z' }),
    ];
    expect(matchCost(order(), costs)?.id).toBe('store');
  });

  it('店铺级成本还未生效时，使用已生效的跨店通用成本', () => {
    const costs = [
      cost({ id: 'shared', storeId: null, effectiveFrom: '2026-09-01T00:00:00Z' }),
      cost({ id: 'storeLater', storeId: 's1', effectiveFrom: '2026-09-20T00:00:00Z' }),
    ];
    expect(matchCost(order({ orderedAt: '2026-09-15T00:00:00Z' }), costs)?.id).toBe('shared');
  });

  it('其他店铺的店铺级成本不参与匹配', () => {
    const costs = [cost({ id: 'otherStore', storeId: 's2' })];
    expect(matchCost(order(), costs)).toBeNull();
  });

  it('三种键都匹配不到时返回 null', () => {
    const costs = [cost({ keyValue: 'MC-OTHER' })];
    expect(matchCost(order(), costs)).toBeNull();
  });

  it('生效时间晚于下单时间的成本不匹配', () => {
    const costs = [cost({ effectiveFrom: '2026-09-20T00:00:00Z' })];
    expect(matchCost(order({ orderedAt: '2026-09-15T00:00:00Z' }), costs)).toBeNull();
  });
});
