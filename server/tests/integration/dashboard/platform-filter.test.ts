import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { openDashboard } from '../../../src/dashboard/access.js';
import { getOverviewView, getVarianceView } from '../../../src/dashboard/services/overview-view.js';
import { getStoresOverview } from '../../../src/dashboard/services/stores-overview.js';
import { platform, registerTestPlatform } from '../../../src/platforms/index.js';
import { bindStore } from '../../../src/tenancy/store.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, seedDaily, type DashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

// 测试平台：店铺类型甲、乙；技术服务费在两种店铺类型下叫法不同
registerTestPlatform({
  ...platform('TAOBAO'),
  platform: 'TESTDASH',
  label: '看板测试平台',
  shopTypes: [
    { value: 'A', label: '甲' },
    { value: 'B', label: '乙' },
  ],
  feeLabel: (feeKind, shopType) => (feeKind === 'TECH_SERVICE' ? `${shopType ?? ''}技术服务费` : platform('PDD').feeLabel(feeKind, null)),
});

const NOW = new Date('2026-09-27T04:00:00Z');
const RANGE = { from: '2026-09-20', to: '2026-09-26' };
const open = (env: DashEnv, view: 'stores' | 'overview', params: Record<string, string> = {}) => openDashboard(env.deps, env.who, { ...RANGE, ...params }, { view, now: NOW });

/** 在测试平台上再绑两家店（甲、乙各一家），带生效 run */
async function addTestStores(env: DashEnv): Promise<[string, string]> {
  const { db, redis } = env.auth.deps;
  const ids: string[] = [];
  for (const [shopType, name] of [
    ['A', '甲店'],
    ['B', '乙店'],
  ] as const) {
    const { storeId } = await bindStore({ db, redis }, { ...env.who, role: 'OWNER' }, { platform: 'TESTDASH', shopType, platformStoreId: `TD-${randomUUID().slice(0, 8)}`, storeName: name });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    await db.storeProfitState.create({ data: { tenantId: env.tenantId, storeId, activeRunId: runId } });
    env.stores.push(storeId);
    env.runs[storeId] = runId;
    ids.push(storeId);
  }
  return [ids[0] as string, ids[1] as string];
}

const fees = (tech: string) => ({ TECH_SERVICE: { estimated: tech, actual: '0', combined: tech } });

/** 009 T027：看板按平台筛选、标出平台，费用项按店铺的平台和店铺类型显示 */
describe('看板平台筛选', () => {
  it('platform 与 stores 取交集；交集为空时返回空结果、不报错；不认识的平台 400', async () => {
    const env = await makeDashEnv(1);
    const pdd = env.stores[0] as string;
    const [a, b] = await addTestStores(env);

    expect((await open(env, 'stores', { platform: 'TESTDASH' })).scope.storeIds).toEqual([a, b]);
    expect((await open(env, 'stores', { platform: 'ALL' })).scope.storeIds).toEqual([pdd, a, b]);
    expect((await open(env, 'stores', { platform: 'TESTDASH', stores: `${pdd},${a}` })).scope.storeIds).toEqual([a]);
    const none = await open(env, 'stores', { platform: 'TESTDASH', stores: pdd });
    expect(none.scope.storeIds).toEqual([]);
    expect(none.filter.platform).toBe('TESTDASH');
    expect(await getStoresOverview(env.deps, none)).toMatchObject({ rows: [], totals: { income: '0.0000' } });
    expect((await open(env, 'stores', { platform: 'DOUYIN' })).errors.length).toBeGreaterThan(0);
  });

  it('按店拆分的行带 platformLabel；多店汇总等于各店之和；费用项按店铺的平台和店铺类型显示', async () => {
    const env = await makeDashEnv(1);
    const pdd = env.stores[0] as string;
    const [a, b] = await addTestStores(env);
    await seedDaily(env, [
      { storeId: pdd, date: '2026-09-22', income: '100', combinedProfit: '10', byFeeKind: fees('-1') },
      { storeId: a, date: '2026-09-22', income: '200', combinedProfit: '20', byFeeKind: fees('-2') },
      { storeId: b, date: '2026-09-22', income: '300', combinedProfit: '30', byFeeKind: fees('-3') },
    ]);

    const all = await getStoresOverview(env.deps, await open(env, 'stores', { sort: 'income', order: 'asc' }));
    expect(all.rows.map((r) => [r.storeName, r.platformLabel, r.income])).toEqual([
      ['店铺1', '拼多多', '100.0000'],
      ['甲店', '甲', '200.0000'],
      ['乙店', '乙', '300.0000'],
    ]);
    expect(all.totals).toMatchObject({ income: '600.0000', combinedProfit: '60.0000' });
    const tb = await getStoresOverview(env.deps, await open(env, 'stores', { platform: 'TESTDASH' }));
    expect(tb.totals).toMatchObject({ income: '500.0000', combinedProfit: '50.0000' });

    // 只看甲店：费用项用甲店的叫法；两种店铺类型混在一起时用通用叫法
    const onlyA = await getOverviewView(env.deps, await open(env, 'overview', { stores: a }));
    expect(onlyA.feeLabels['TECH_SERVICE']).toBe('A技术服务费');
    const mixed = await getOverviewView(env.deps, await open(env, 'overview', { platform: 'TESTDASH' }));
    expect(mixed.feeLabels['TECH_SERVICE']).toBe('技术服务费');

    const v = await getVarianceView(env.deps, await open(env, 'overview'));
    expect(v.byStore.map((s) => [s.platformLabel, s.feeLabels['TECH_SERVICE']])).toEqual([
      ['拼多多', '技术服务费'],
      ['甲', 'A技术服务费'],
      ['乙', 'B技术服务费'],
    ]);
  });
});
