import type { CheckInput, StoreCheckInput } from '../../../src/diagnosis/types.js';

/** 一家各项都正常的店铺；各用例只改相关字段 */
export function store(p: Partial<StoreCheckInput> = {}): StoreCheckInput {
  return {
    storeId: 's1',
    storeName: '旗舰店',
    hasAnyData: true,
    current: { income: '10000', combinedProfit: '1000', margin: '0.1' },
    compare: { income: '10000', combinedProfit: '1000' },
    products: [{ productId: 'P1', name: '保温杯', income: '10000', combinedProfit: '1000' }],
    costCoverage: '1',
    missingCostProductCount: 0,
    sellerFeeMissing: false,
    hasPromoData: true,
    plans: [{ planId: 'PL1', name: '搜索计划', spend: '100', actualRoi: '8', breakevenRoi: '4', verdict: 'PROFIT', estimatedLoss: null, suggestedMinRoi: null }],
    lossWithoutPromoProducts: [],
    funnel: [{ productId: 'P1', name: '保温杯', visitors: 1000, paidBuyers: 50 }],
    funnelCompare: { visitors: 1000, paidBuyers: 50 },
    refunds: [{ productId: 'P1', name: '保温杯', orders: 100, refundOrders: 5 }],
    refundCompare: { orders: 100, refundOrders: 5 },
    syncStale: [],
    variance: [],
    rebuilding: false,
    ...p,
  };
}
export const input = (stores: StoreCheckInput[], p: Partial<CheckInput> = {}): CheckInput => ({ periodDays: 7, hasCompare: true, stores, ...p });

/** 有问题的样例：两个亏钱计划（估算亏损合计 480）、成本覆盖率 90%、订单报表超时 */
export function problemInput(): CheckInput {
  return input([
    store({
      plans: [
        { planId: 'PL1', name: '搜索-保温杯主推', spend: '1000', actualRoi: '3', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '250', suggestedMinRoi: '4.00' },
        { planId: 'PL2', name: '场景-雨伞', spend: '500', actualRoi: '1.5', breakevenRoi: '3', verdict: 'LOSS', estimatedLoss: '230', suggestedMinRoi: '3.00' },
      ],
      costCoverage: '0.9',
      missingCostProductCount: 3,
      syncStale: [{ kind: 'ORDER', kindLabel: '订单', lastSuccessAt: '2026-09-25T02:00:00Z' }],
    }),
  ]);
}
