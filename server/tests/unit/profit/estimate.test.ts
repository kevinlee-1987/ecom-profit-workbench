import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS } from '../../../src/adapters/pdd/fee-defaults.js';
import { estimateOrder } from '../../../src/profit/core/estimate.js';
import type { FeeRuleInput } from '../../../src/profit/core/schemas.js';
import type { ComponentResult, FeeKind, RefundRateStats } from '../../../src/profit/core/types.js';
import { D, money, sum } from '../../../src/shared/decimal.js';
import { cost, feeRule, order, sellerFee, sellerFeeRow } from '../../fixtures/profit/builders.js';

const stats = (over: Partial<RefundRateStats> = {}): RefundRateStats => ({
  productRate: new D('0.1'),
  productSample: 40,
  storeRate: new D('0.05'),
  ...over,
});
const rules = (...overrides: FeeRuleInput[]): FeeRuleInput[] => [
  ...PDD_FEE_DEFAULTS,
  feeRule({ id: 'ins', feeKind: 'SHIPPING_INSURANCE', method: 'FIXED_PER_ORDER', value: '0.35' }),
  ...overrides,
];
const comp = (cs: ComponentResult[], kind: FeeKind): ComponentResult | undefined => cs.find((c) => c.feeKind === kind);
const amt = (cs: ComponentResult[], kind: FeeKind): string | undefined => comp(cs, kind)?.amount.toFixed(4);

describe('estimateOrder（FR-001..006、FR-008）', () => {
  const base = () =>
    estimateOrder(order({ orderNo: 'O-1', sellerIncome: '50.00' }), {
      costs: [cost({ id: 'c1', unitCost: '20.00' })],
      feeRules: rules(),
      sellerFee: sellerFee(),
      refundStats: stats(),
    });

  it('US1-1：每个费用项都有金额、来源和参数', () => {
    const r = base();
    expect(amt(r.components, 'INCOME')).toBe('50.0000');
    expect(amt(r.components, 'GOODS_COST')).toBe('-20.0000');
    expect(amt(r.components, 'TECH_SERVICE')).toBe('-0.3000');
    expect(amt(r.components, 'COMMISSION')).toBe('0.0000');
    expect(amt(r.components, 'SHIPPING_INSURANCE')).toBe('-0.3500');
    expect(amt(r.components, 'WAYBILL')).toBe('-2.5000');
    expect(amt(r.components, 'PACKAGING')).toBe('-0.8000');
    // 售后损耗 = 退款率 × (成交收入 − 可退还平台费) = 0.1 × (50 − 0.30 − 0) = 4.97
    expect(amt(r.components, 'REFUND_LOSS_EST')).toBe('-4.9700');
    for (const c of r.components) {
      expect(c.basis).toBe('ESTIMATED');
      expect(c.source).toBeTruthy();
      expect(Object.keys(c.params).length).toBeGreaterThan(0);
    }
    expect(comp(r.components, 'INCOME')?.source).toBe('ORDER');
    expect(comp(r.components, 'GOODS_COST')?.source).toBe('COST_TABLE');
    expect(comp(r.components, 'GOODS_COST')?.params).toMatchObject({ costRecordId: 'c1', unitCost: '20', qty: '1' });
    expect(comp(r.components, 'TECH_SERVICE')?.source).toBe('FEE_RULE');
    expect(comp(r.components, 'WAYBILL')?.source).toBe('SELLER_CONFIG');
    expect(comp(r.components, 'REFUND_LOSS_EST')?.source).toBe('HISTORICAL_RATE');
    expect(comp(r.components, 'REFUND_LOSS_EST')?.params).toMatchObject({ refundRate: '0.1', sampleSize: '40', scope: 'PRODUCT' });
  });

  it('不变量 2：estimatedProfit 等于各 ESTIMATED 项之和，还没有推广费时 prePromoProfit 等于它', () => {
    const r = base();
    expect(r.estimatedProfit.toFixed(4)).toBe('21.0800');
    expect(r.estimatedProfit.equals(sum(r.components.map((c) => c.amount)))).toBe(true);
    expect(r.prePromoProfit.equals(r.estimatedProfit)).toBe(true);
    expect(r.status).toBe('ESTIMATED');
    expect(r.promoPending).toBe(true);
    expect(r.actualProfit).toBeNull();
    expect(r.income.toFixed(2)).toBe('50.00');
  });

  it('默认费率标注为未校准（M0 前的占位值）', () => {
    const r = base();
    expect(comp(r.components, 'TECH_SERVICE')?.params).toMatchObject({ origin: 'DEFAULT', calibrated: 'false' });
  });

  it('US1-3：成本缺失时标记 costMissing，不出现 GOODS_COST，其他项照常计算', () => {
    const r = estimateOrder(order({ merchantCode: 'NO-COST' }), {
      costs: [cost()],
      feeRules: rules(),
      sellerFee: sellerFee(),
      refundStats: stats(),
    });
    expect(r.costMissing).toBe(true);
    expect(comp(r.components, 'GOODS_COST')).toBeUndefined();
    expect(comp(r.components, 'TECH_SERVICE')).toBeDefined();
    expect(comp(r.components, 'WAYBILL')).toBeDefined();
  });

  it('quantity = 3 时成本和包材按 3 件计算，面单只算 1 票', () => {
    const r = estimateOrder(order({ quantity: 3, sellerIncome: '150.00' }), {
      costs: [cost({ unitCost: '20.00' })],
      feeRules: rules(),
      sellerFee: sellerFee(),
      refundStats: stats(),
    });
    expect(amt(r.components, 'GOODS_COST')).toBe('-60.0000');
    expect(amt(r.components, 'PACKAGING')).toBe('-2.4000');
    expect(amt(r.components, 'WAYBILL')).toBe('-2.5000');
  });

  it('商品覆盖行只填了面单时，包材和可回收比例逐字段回退到店铺默认值', () => {
    const r = estimateOrder(order(), {
      costs: [cost()],
      feeRules: rules(),
      sellerFee: sellerFee(
        sellerFeeRow({ waybillPerOrder: '2.50', packagingPerUnit: '0.80', returnRecoveryRatio: '0.9' }),
        sellerFeeRow({ productId: 'p1', waybillPerOrder: '3.20', packagingPerUnit: null, returnRecoveryRatio: null }),
      ),
      refundStats: stats(),
    });
    expect(amt(r.components, 'WAYBILL')).toBe('-3.2000');
    expect(amt(r.components, 'PACKAGING')).toBe('-0.8000');
    expect(comp(r.components, 'WAYBILL')?.params).toMatchObject({ scope: 'PRODUCT' });
    expect(comp(r.components, 'PACKAGING')?.params).toMatchObject({ scope: 'STORE' });
  });

  it('店铺没有设置面单包材时按 0 计算并标记未设置', () => {
    const r = estimateOrder(order(), {
      costs: [cost()],
      feeRules: rules(),
      sellerFee: { rows: [] },
      refundStats: stats(),
    });
    expect(amt(r.components, 'WAYBILL')).toBe('0.0000');
    expect(comp(r.components, 'WAYBILL')?.params).toMatchObject({ configured: 'false' });
  });

  it('0 元订单不报错', () => {
    const r = estimateOrder(order({ sellerIncome: '0' }), {
      costs: [cost({ unitCost: '0' })],
      feeRules: rules(),
      sellerFee: sellerFee(),
      refundStats: stats(),
    });
    expect(r.income.isZero()).toBe(true);
    expect(amt(r.components, 'REFUND_LOSS_EST')).toBe('0.0000');
  });

  it('商品样本 ≥ 30 单时用商品退款率，少于 30 单时用店铺退款率（FR-006）', () => {
    const at = (s: RefundRateStats) =>
      estimateOrder(order({ sellerIncome: '100.00' }), {
        costs: [cost()],
        feeRules: [...PDD_FEE_DEFAULTS],
        sellerFee: sellerFee(),
        refundStats: s,
      });
    const product = at(stats({ productRate: new D('0.1'), productSample: 30 }));
    const store = at(stats({ productRate: new D('0.1'), productSample: 29 }));
    const none = at(stats({ productRate: null, productSample: 0 }));
    // 0.1 × (100 − 0.6) = 9.94；0.05 × 99.4 = 4.97
    expect(amt(product.components, 'REFUND_LOSS_EST')).toBe('-9.9400');
    expect(amt(store.components, 'REFUND_LOSS_EST')).toBe('-4.9700');
    expect(comp(store.components, 'REFUND_LOSS_EST')?.params).toMatchObject({ scope: 'STORE' });
    expect(amt(none.components, 'REFUND_LOSS_EST')).toBe('-4.9700');
  });

  it('售后损耗不重复扣成本：成本变化不影响售后损耗', () => {
    const at = (unitCost: string) =>
      estimateOrder(order(), {
        costs: [cost({ unitCost })],
        feeRules: rules(),
        sellerFee: sellerFee(),
        refundStats: stats(),
      });
    expect(amt(at('10').components, 'REFUND_LOSS_EST')).toBe(amt(at('30').components, 'REFUND_LOSS_EST'));
  });

  it('费用项金额保留 4 位小数，合计与各项之和一致', () => {
    const r = estimateOrder(order({ sellerIncome: '33.33' }), {
      costs: [cost({ unitCost: '11.11' })],
      feeRules: rules(),
      sellerFee: sellerFee(),
      refundStats: stats({ productRate: new D('0.0333') }),
    });
    for (const c of r.components) expect(c.amount.decimalPlaces()).toBeLessThanOrEqual(4);
    expect(r.estimatedProfit.equals(sum(r.components.map((c) => c.amount)))).toBe(true);
  });

  it('未支付的订单不计算利润', () => {
    expect(() =>
      estimateOrder(order({ paidAt: null }), { costs: [], feeRules: rules(), sellerFee: sellerFee(), refundStats: stats() }),
    ).toThrow('未支付');
  });

  it('按类目覆盖的费率生效', () => {
    const r = estimateOrder(order({ categoryId: 'cat-home', sellerIncome: '100' }), {
      costs: [cost()],
      feeRules: rules(feeRule({ id: 'catRule', feeKind: 'COMMISSION', categoryId: 'cat-home', value: '0.02' })),
      sellerFee: sellerFee(),
      refundStats: stats(),
    });
    expect(amt(r.components, 'COMMISSION')).toBe('-2.0000');
    expect(comp(r.components, 'COMMISSION')?.params).toMatchObject({ feeRuleId: 'catRule', origin: 'OVERRIDE' });
    expect(money('1').isZero()).toBe(false);
  });
});
