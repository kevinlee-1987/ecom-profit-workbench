import { describe, expect, it } from 'vitest';
import { runChecks } from '../../../src/diagnosis/checks/index.js';
import type { CheckInput, Finding, StoreCheckInput } from '../../../src/diagnosis/types.js';
import { input, store } from '../../fixtures/diagnosis/check-input.js';

const get = (fs: Finding[], checkId: string, storeId: string | null = 's1') => fs.find((f) => f.checkId === checkId && f.storeId === storeId);
const sev = (s: Partial<StoreCheckInput>, checkId: string, p: Partial<CheckInput> = {}) => get(runChecks(input([store(s)], p)), checkId)?.severity;

describe('体检清单（007 T007，contracts/checks.md）', () => {
  it('一切正常时没有问题项', () => {
    expect(runChecks(input([store()])).filter((f) => f.severity !== 'OK')).toEqual([]);
  });

  it('profit.trend：下降 49.99% → MEDIUM，50% → HIGH，由正转负 → HIGH，下降不到 20% → OK，无对比期 → OK', () => {
    const at = (cur: string) => sev({ current: { income: '1', combinedProfit: cur, margin: null } }, 'profit.trend');
    expect(at('500.1')).toBe('MEDIUM');
    expect(at('500')).toBe('HIGH');
    expect(at('-1')).toBe('HIGH');
    expect(at('800.01')).toBe('OK');
    expect(at('800')).toBe('MEDIUM');
    expect(sev({ current: { income: '1', combinedProfit: '-1', margin: null } }, 'profit.trend', { hasCompare: false })).toBe('OK');
  });

  it('profit.lossProducts：亏损合计恰好为销售额 5% → HIGH；最多列 5 个，按亏损额排序', () => {
    const products = Array.from({ length: 7 }, (_, i) => ({ productId: `P${i}`, name: `商品${i}`, income: '100', combinedProfit: `-${(i + 1) * 10}` }));
    // 亏损合计 10+20+…+70 = 280；销售额 5600 → 恰好 5%
    const f = get(runChecks(input([store({ products, current: { income: '5600', combinedProfit: '1000', margin: null } })])), 'profit.lossProducts');
    expect(f?.severity).toBe('HIGH');
    expect(f?.subjects.map((s) => s.name)).toEqual(['商品6', '商品5', '商品4', '商品3', '商品2']);
    expect(sev({ products, current: { income: '5600.01', combinedProfit: '1000', margin: null } }, 'profit.lossProducts')).toBe('MEDIUM');
  });

  it('profit.costCoverage 与 profit.sellerFee 的边界', () => {
    expect(sev({ costCoverage: '0.7999' }, 'profit.costCoverage')).toBe('HIGH');
    expect(sev({ costCoverage: '0.8' }, 'profit.costCoverage')).toBe('MEDIUM');
    expect(sev({ costCoverage: '0.9499' }, 'profit.costCoverage')).toBe('MEDIUM');
    expect(sev({ costCoverage: '0.95' }, 'profit.costCoverage')).toBe('OK');
    expect(sev({ sellerFeeMissing: true }, 'profit.sellerFee')).toBe('MEDIUM');
  });

  it('推广：亏钱计划 HIGH（最多 5 个，按估算亏损）；不推广也亏损 HIGH；接近保本 LOW；没有推广数据 → INSUFFICIENT_DATA', () => {
    const plans = Array.from({ length: 6 }, (_, i) => ({ planId: `PL${i}`, name: `计划${i}`, spend: '100', actualRoi: '2', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: `${i + 1}0`, suggestedMinRoi: '4.00' }));
    const f = get(runChecks(input([store({ plans })])), 'roi.lossPlans');
    expect(f?.severity).toBe('HIGH');
    expect(f?.subjects.map((s) => s.id)).toEqual(['PL5', 'PL4', 'PL3', 'PL2', 'PL1']);
    expect(f?.facts.find((x) => x.label === '估算亏损合计')?.text).toBe('210.00 元');
    expect(sev({ lossWithoutPromoProducts: [{ productId: 'P1', name: '保温杯', prePromoMargin: '-0.05' }] }, 'roi.lossWithoutPromo')).toBe('HIGH');
    expect(sev({ plans: [{ ...store().plans[0]!, verdict: 'NEAR_BREAKEVEN' }] }, 'roi.nearBreakeven')).toBe('LOW');
    expect(get(runChecks(input([store({ hasPromoData: false })])), 'roi.lossPlans')).toMatchObject({ severity: 'INSUFFICIENT_DATA', insufficientReason: '旗舰店 本期没有推广数据' });
  });

  it('conv.lowPayConv：访客门槛 max(100, 中位数)；支付转化率恰为店铺的 0.5 不算；conv.trend；没有商品日数据 → INSUFFICIENT_DATA', () => {
    // 店铺转化率 = (10 + 200) / (1000 + 1000) = 10.5%；0.5 倍 = 5.25%
    const funnel = (paid: number) => [
      { productId: 'P1', name: '保温杯', visitors: 1000, paidBuyers: paid },
      { productId: 'P2', name: '雨伞', visitors: 1000, paidBuyers: 200 },
      { productId: 'P3', name: '小众', visitors: 99, paidBuyers: 0 },
    ];
    expect(sev({ funnel: funnel(10) }, 'conv.lowPayConv')).toBe('MEDIUM');
    // 店铺 (50 + 150) / 2000 = 10%，P1 恰为 5%（一半）→ 不算
    expect(sev({ funnel: [{ productId: 'P1', name: '保温杯', visitors: 1000, paidBuyers: 50 }, { productId: 'P2', name: '雨伞', visitors: 1000, paidBuyers: 150 }] }, 'conv.lowPayConv')).toBe('OK');
    // 访客低于门槛（中位数 1000）的商品不判定
    expect(get(runChecks(input([store({ funnel: funnel(10) })])), 'conv.lowPayConv')?.subjects.map((s) => s.id)).toEqual(['P1']);
    expect(sev({ funnel: null }, 'conv.lowPayConv')).toBe('INSUFFICIENT_DATA');
    expect(sev({ funnel: [{ productId: 'P1', name: '保温杯', visitors: 1000, paidBuyers: 40 }], funnelCompare: { visitors: 1000, paidBuyers: 50 } }, 'conv.trend')).toBe('MEDIUM');
    expect(sev({ funnel: [{ productId: 'P1', name: '保温杯', visitors: 1000, paidBuyers: 41 }], funnelCompare: { visitors: 1000, paidBuyers: 50 } }, 'conv.trend')).toBe('OK');
  });

  it('after.highRefund：订单 19 不判定；1.5 倍与 +5 个百分点取较大者；≥ 2 倍 → HIGH；after.trend 上升 3 个百分点的边界', () => {
    // 店铺退款率 10%：门槛 max(15%, 15%) = 15%，HIGH 门槛 20%
    const refunds = (orders: number, refundOrders: number) => [
      { productId: 'P1', name: '保温杯', orders, refundOrders },
      { productId: 'P2', name: '雨伞', orders: 1000 - orders, refundOrders: 100 - refundOrders },
    ];
    expect(sev({ refunds: refunds(100, 20) }, 'after.highRefund')).toBe('HIGH');
    expect(sev({ refunds: refunds(100, 15) }, 'after.highRefund')).toBe('MEDIUM');
    expect(sev({ refunds: refunds(19, 19) }, 'after.highRefund')).toBe('OK');
    // 店铺退款率 2%：门槛取 max(3%, 7%) = 7%
    const low = (r: number) => [
      { productId: 'P1', name: '保温杯', orders: 100, refundOrders: r },
      { productId: 'P2', name: '雨伞', orders: 900, refundOrders: 20 - r },
    ];
    expect(sev({ refunds: low(6) }, 'after.highRefund')).toBe('OK');
    expect(sev({ refunds: low(7) }, 'after.highRefund')).toBe('HIGH');
    expect(sev({ refunds: [{ productId: 'P1', name: '保温杯', orders: 100, refundOrders: 8 }], refundCompare: { orders: 100, refundOrders: 5 } }, 'after.trend')).toBe('MEDIUM');
    expect(sev({ refunds: [{ productId: 'P1', name: '保温杯', orders: 1000, refundOrders: 79 }], refundCompare: { orders: 100, refundOrders: 5 } }, 'after.trend')).toBe('OK');
  });

  it('数据质量：同步超时 HIGH；差额 50 元且 10% 的边界，≥ 30% → HIGH；重算中 LOW', () => {
    expect(sev({ syncStale: [{ kind: 'ORDER', kindLabel: '订单', lastSuccessAt: '2026-09-25T00:00:00Z' }] }, 'data.syncStale')).toBe('HIGH');
    const v = (estimated: string, actual: string) => sev({ variance: [{ feeKind: 'TECH_SERVICE', label: '技术服务费', estimated, actual }] }, 'data.variance');
    expect(v('-500', '-550')).toBe('MEDIUM');
    expect(v('-500', '-549.99')).toBe('OK');
    expect(v('-400', '-449.99')).toBe('OK');
    expect(v('-200', '-260')).toBe('HIGH');
    expect(v('0', '-60')).toBe('HIGH');
    expect(sev({ rebuilding: true }, 'data.rebuilding')).toBe('LOW');
  });

  it('多店：面单包材未设置、正在重算各合并为一条，列出涉及的店铺；只涉及一家店时带 storeId', () => {
    const fs = runChecks(input([store({ sellerFeeMissing: true, rebuilding: true }), store({ storeId: 's2', storeName: '二店', sellerFeeMissing: true }), store({ storeId: 's3', storeName: '三店' })]));
    const fee = fs.filter((f) => f.checkId === 'profit.sellerFee');
    expect(fee).toHaveLength(1);
    expect(fee[0]).toMatchObject({ storeId: null, severity: 'MEDIUM', subjects: [{ name: '旗舰店' }, { name: '二店' }] });
    expect(fee[0]?.facts[0]).toMatchObject({ kind: 'count', raw: '2' });
    expect(fee[0]?.template).toContain('（旗舰店、二店）');
    const rb = fs.filter((f) => f.checkId === 'data.rebuilding');
    expect(rb).toHaveLength(1);
    expect(rb[0]).toMatchObject({ storeId: 's1', severity: 'LOW' });
  });

  it('多店：按店分别判定，另有合计的 profit.trend、roi.lossPlans；没有数据的店铺只有一条 INSUFFICIENT_DATA', () => {
    const lossPlan = { planId: 'PL9', name: '亏钱计划', spend: '100', actualRoi: '2', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '100', suggestedMinRoi: '4.00' };
    const fs = runChecks(input([store({ plans: [lossPlan] }), store({ storeId: 's2', storeName: '二店', plans: [{ ...lossPlan, planId: 'PL8' }] }), store({ storeId: 's3', storeName: '空店', hasAnyData: false })]));
    expect(get(fs, 'roi.lossPlans', null)?.facts.find((f) => f.label === '估算亏损合计')?.text).toBe('200.00 元');
    expect(get(fs, 'profit.trend', null)?.severity).toBe('OK');
    expect(fs.filter((f) => f.storeId === 's3')).toMatchObject([{ checkId: 'store.noData', severity: 'INSUFFICIENT_DATA' }]);
  });

  it('Fact key 从 F1 连续编号；模板中的引用都是本 Finding 的 key；Fact.text 用展示格式', () => {
    const plans = [{ planId: 'PL1', name: '搜索计划', spend: '1000', actualRoi: '3', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '250', suggestedMinRoi: '4.00' }];
    const fs = runChecks(input([store({ plans, costCoverage: '0.9', missingCostProductCount: 2 })]));
    const keys = fs.flatMap((f) => f.facts.map((x) => x.key));
    expect(keys).toEqual(keys.map((_, i) => `F${i + 1}`));
    for (const f of fs) for (const ref of f.template.match(/\{F\d+\}/g) ?? []) expect(f.facts.map((x) => `{${x.key}}`)).toContain(ref);
    const plan = get(fs, 'roi.lossPlans');
    expect(plan?.facts.map((x) => x.text)).toEqual(['1', '250.00 元', '1,000.00 元', '3.00', '4.00', '250.00 元', '4.00']);
    expect(plan?.template).toMatch(/^\{F\d+\} 个推广计划在亏钱，合计约亏 \{F\d+\}；搜索计划 实际 ROI \{F\d+\}，低于保本 \{F\d+\}，建议目标 ROI 不低于 \{F\d+\}$/);
    expect(get(fs, 'profit.costCoverage')?.facts.map((x) => x.text)).toEqual(['90.0%', '2']);
  });
});
