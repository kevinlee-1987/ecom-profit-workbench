import { afterAll, describe, expect, it } from 'vitest';
import { openDashboard } from '../../../src/dashboard/access.js';
import { getOverviewView } from '../../../src/dashboard/services/overview-view.js';
import { PlanVisibleRangeProvider } from '../../../src/tenancy/visible-from.js';
import { setPlan } from '../../../src/tenancy/plan-change.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, seedDaily } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

const NOW = new Date('2026-09-27T04:00:00Z');

describe('套餐可查看范围（006 T066、FR-023、FR-033）', () => {
  it('免费版请求 8 天前的数据被截取且 clampedFrom = true；14、30 天统计期报错；升级后下一次请求即可查看更早数据', async () => {
    const env = await makeDashEnv(1, { plan: 'FREE' });
    const s = env.stores[0] as string;
    const deps = { ...env.deps, visible: new PlanVisibleRangeProvider(env.deps.db, () => NOW) };
    await seedDaily(env, [
      { storeId: s, date: '2026-09-19', income: '500', combinedProfit: '50' },
      { storeId: s, date: '2026-09-25', income: '100', combinedProfit: '10' },
    ]);
    const params = { from: '2026-09-19', to: '2026-09-26' };
    const ctx = await openDashboard(deps, env.who, params, { view: 'overview', now: NOW });
    expect(ctx).toMatchObject({ clampedFrom: true, filter: { from: '2026-09-21' }, visible: { visibleFrom: '2026-09-21', visibleDays: 7 } });
    expect((await getOverviewView(deps, ctx)).totals.income).toBe('100.0000');

    for (const window of ['14', '30']) expect((await openDashboard(deps, env.who, { window }, { view: 'breakeven', now: NOW })).errors).toHaveLength(1);
    expect((await openDashboard(deps, env.who, { window: '7' }, { view: 'breakeven', now: NOW })).errors).toEqual([]);

    await setPlan(env.deps.db, 'op', env.tenantId, { planCode: 'PAID_1', effectiveFrom: '2026-09-27T00:00:00Z', reason: '已付款' });
    const after = await openDashboard(deps, env.who, params, { view: 'overview', now: NOW });
    expect(after).toMatchObject({ clampedFrom: false, filter: { from: '2026-09-19' } });
    expect((await getOverviewView(deps, after)).totals.income).toBe('600.0000');
  });
});
