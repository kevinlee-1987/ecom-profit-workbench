import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS, PDD_REFUNDABLE_FEE_KINDS } from '../../../src/adapters/pdd/fee-defaults.js';
import { displayLabel, platform, platforms, registerTestPlatform, type PlatformDescriptor } from '../../../src/platforms/index.js';

/** 009 T004：服务端平台注册表 */
describe('平台注册表', () => {
  it('拼多多：子类、计划类型与原来写死的值一致；没有店铺类型', () => {
    const p = platform('PDD');
    expect(p.label).toBe('拼多多');
    expect(p.shopTypes).toEqual([]);
    expect(p.subKinds).toEqual({ ORDER: [], BILL: ['FUND_DETAIL', 'RECONCILIATION'], PROMO: ['FULL_SITE', 'SEARCH', 'SCENE'], PRODUCT: [] });
    expect(p.planTypes).toEqual([
      { value: 'FULL_SITE', label: '全站推广' },
      { value: 'SEARCH', label: '搜索推广' },
      { value: 'SCENE', label: '场景推广' },
    ]);
    expect(p.subKindLabel('RECONCILIATION')).toBe('对账单');
  });

  it('拼多多的利润口径与原来的 profitPlatform 相同', () => {
    const p = platform('PDD').profit(null);
    expect(p.feeDefaults).toBe(PDD_FEE_DEFAULTS);
    expect(p.refundableFeeKinds).toBe(PDD_REFUNDABLE_FEE_KINDS);
    expect(p.mapBillType('不存在的类型').unmapped).toBe(true);
  });

  it('淘宝：一个平台两种店铺类型；M0 前的口径是占位（没有默认费率，账单类型一律未匹配），利润计算可以跑通', () => {
    const t = platform('TAOBAO');
    expect(t.label).toBe('淘宝');
    expect(t.shopTypes).toEqual([
      { value: 'TAOBAO', label: '淘宝' },
      { value: 'TMALL', label: '天猫' },
    ]);
    expect(t.subKinds).toEqual({ ORDER: [], BILL: [], PROMO: [], PRODUCT: [] });
    for (const shopType of ['TAOBAO', 'TMALL']) {
      const pr = t.profit(shopType);
      expect(pr.feeDefaults).toEqual([]);
      expect(pr.refundableFeeKinds).toEqual([]);
      expect(pr.mapBillType('技术服务费')).toEqual({ feeKind: 'OTHER', unmapped: true });
    }
  });

  it('显示名：拼多多店「拼多多」，淘宝平台的店按店铺类型「淘宝」「天猫」；费用项名称', () => {
    expect(displayLabel('PDD', null)).toBe('拼多多');
    expect(displayLabel('TAOBAO', 'TAOBAO')).toBe('淘宝');
    expect(displayLabel('TAOBAO', 'TMALL')).toBe('天猫');
    expect(displayLabel('TAOBAO', null)).toBe('淘宝');
    expect(platform('PDD').feeLabel('TECH_SERVICE', null)).toBe('技术服务费');
    expect(platform('TAOBAO').feeLabel('COMMISSION', 'TMALL')).toBe('佣金');
  });

  it('未注册的平台抛可读错误；测试平台可以注册', () => {
    expect(() => platform('DOUYIN')).toThrow(/DOUYIN/);
    const test: PlatformDescriptor = { ...platform('PDD'), platform: 'TESTPF', label: '测试平台' };
    registerTestPlatform(test);
    expect(platform('TESTPF').label).toBe('测试平台');
    expect(platforms().map((p) => p.platform)).toEqual(expect.arrayContaining(['PDD', 'TAOBAO', 'TESTPF']));
  });
});

/** 009 代码审查：各平台的报表规格由入库模块组装依赖时注册 */
describe('registerPlatformReports', () => {
  it('每个已注册的平台都把自己的报表规格注册进来', async () => {
    const { ReportRegistry } = await import('../../../src/ingest/registry.js');
    const { TEST_SPEC } = await import('../../fixtures/ingest/test-spec.js');
    const { registerPlatformReports } = await import('../../../src/platforms/index.js');
    registerTestPlatform({ ...platform('PDD'), platform: 'TESTREG', label: '注册测试平台', registerReports: (r) => r.registerSpec({ ...TEST_SPEC, platform: 'TESTREG', ruleVersion: 'testreg@1' }) });
    const registry = new ReportRegistry();
    registerPlatformReports(registry);
    expect(registry.spec('TESTREG', 'ORDER', null)?.ruleVersion).toBe('testreg@1');
  });
});
