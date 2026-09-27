import { describe, expect, it } from 'vitest';
import { evaluateAlerts, type AlertInput } from '../../../src/dashboard/alerts.js';

const NOW = new Date('2026-09-27T12:00:00Z');
const H = 3_600_000;
const ago = (h: number) => new Date(NOW.getTime() - h * H);
const all = (h: number | null) => (['ORDER', 'BILL', 'PROMO', 'PRODUCT'] as const).map((kind) => ({ kind, lastSuccessAt: h === null ? null : ago(h), lastFailure: null }));
const canWrite = { cost: true, sellerFee: true, plan: true };
type StoreInput = AlertInput['stores'][number];

function store(s: Partial<StoreInput> = {}): StoreInput {
  return { storeId: 's1', storeName: '店 1', syncEnabled: true, boundAt: ago(24 * 30), sync: all(1), sellerFeeConfigured: true, rebuilding: false, ...s };
}
function input(s: Partial<StoreInput> = {}, rest: Partial<AlertInput> = {}): AlertInput {
  return { stores: [store(s)], costCoverage: '1', missingProducts: [], canWrite, ...rest };
}

describe('数据可信度提示（006 T009）', () => {
  it('任一类报表超过 24 小时未成功 → 同步超时；恰好 24 小时不算', () => {
    const sync = [...all(1).filter((x) => x.kind !== 'BILL'), { kind: 'BILL' as const, lastSuccessAt: ago(25), lastFailure: { errorCode: 'LOGIN_EXPIRED' } }];
    const r = evaluateAlerts(input({ sync }), NOW);
    expect(r.stores[0]?.syncStale).toEqual([{ kind: 'BILL', lastSuccessAt: ago(25).toISOString(), lastFailure: { errorCode: 'LOGIN_EXPIRED' } }]);
    expect(evaluateAlerts(input({ sync: all(24) }), NOW).stores[0]?.syncStale).toEqual([]);
  });

  it('从未成功时以绑定时间起算；绑定不满 24 小时且没有任何成功 → 首次同步中，不报超时', () => {
    const neverOld = evaluateAlerts(input({ sync: [], boundAt: ago(48) }), NOW).stores[0];
    expect(neverOld?.syncStale.map((x) => x.kind)).toEqual(['ORDER', 'BILL', 'PROMO', 'PRODUCT']);
    expect(neverOld?.firstSyncPending).toBe(false);
    const fresh = evaluateAlerts(input({ sync: all(null), boundAt: ago(2) }), NOW).stores[0];
    expect(fresh).toMatchObject({ firstSyncPending: true, syncStale: [] });
  });

  it('暂停同步只报已暂停；面单包材未设置；重算中', () => {
    expect(evaluateAlerts(input({ syncEnabled: false, sync: all(100) }), NOW).stores[0]).toMatchObject({ syncPaused: true, syncStale: [] });
    expect(evaluateAlerts(input({ sellerFeeConfigured: false }), NOW).stores[0]?.sellerFeeMissing).toBe(true);
    expect(evaluateAlerts(input({ rebuilding: true }), NOW).stores[0]?.rebuilding).toBe(true);
  });

  it('成本覆盖率：0.9499 低于阈值、0.95 不低于；缺失商品按成交额降序最多 20 条', () => {
    const missing = Array.from({ length: 25 }, (_, i) => ({ storeId: 's1', productId: `P${i}`, productName: null, skuId: `K${i}`, merchantCode: null, orderCount: 1, income: `${i}.5000` }));
    const low = evaluateAlerts(input({}, { costCoverage: '0.9499', missingProducts: missing }), NOW).costCoverage;
    expect(low.belowThreshold).toBe(true);
    expect(low.missingProducts).toHaveLength(20);
    expect(low.missingProducts[0]?.productId).toBe('P24');
    expect(evaluateAlerts(input({}, { costCoverage: '0.95' }), NOW).costCoverage.belowThreshold).toBe(false);
    expect(evaluateAlerts(input({}, { costCoverage: null }), NOW).costCoverage.belowThreshold).toBe(false);
  });

  it('数据更新于：各店订单报表最后成功时间中最早的一个；有店铺从未成功时为 null', () => {
    const two: AlertInput = { stores: [store({ sync: all(1) }), store({ storeId: 's2', sync: all(5) })], costCoverage: '1', missingProducts: [], canWrite };
    expect(evaluateAlerts(two, NOW).dataUpdatedAt).toBe(ago(5).toISOString());
    expect(evaluateAlerts(input({ sync: [] }), NOW).dataUpdatedAt).toBeNull();
  });
});
