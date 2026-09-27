import { afterAll, describe, expect, it } from 'vitest';
import { openDashboard, type DashboardContext } from '../../../src/dashboard/access.js';
import { collectAlerts } from '../../../src/dashboard/services/alerts.service.js';
import { getBreakevenView } from '../../../src/dashboard/services/breakeven-view.js';
import { getFunnelView } from '../../../src/dashboard/services/funnel.js';
import { getOverviewView } from '../../../src/dashboard/services/overview-view.js';
import { getProductDrilldown, getProductRank } from '../../../src/dashboard/services/product-rank.js';
import { getStoresOverview } from '../../../src/dashboard/services/stores-overview.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, seedPlans, type DashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

/**
 * 006 T061、SC-003：20 店 × 90 天 × 200 个商品（约 36 万行日汇总），各看板完整的数据准备
 * （鉴权 + RunSnapshot + 视图查询 + 提示区）p95 ≤ 3 秒。设置 RUN_PERF=1 时才运行。
 */
const RUN = process.env.RUN_PERF === '1';
const STORES = 20;
const DAYS = 90;
const PRODUCTS = 200;
const NOW = new Date('2026-09-27T04:00:00Z');
const RANGE = { from: '2026-06-29', to: '2026-09-26' };

async function seedBulk(env: DashEnv) {
  const start = Date.parse('2026-06-29T00:00:00Z');
  for (const storeId of env.stores) {
    const rows = [];
    for (let d = 0; d < DAYS; d++) {
      for (let p = 0; p < PRODUCTS; p++) {
        rows.push({
          tenantId: env.tenantId, storeId, runId: env.runs[storeId] as string, productId: `P${p}`, bizDate: new Date(start + d * 86_400_000), dateBasis: 'ORDER_DATE',
          orderCount: 3, costMissingCount: 0, income: '300', costedIncome: '300', estimatedProfit: '30', actualProfit: '0', combinedProfit: '30', settledOrderCount: 0, settledIncome: '0', promoPendingCount: 0,
          byFeeKind: { GOODS_COST: { estimated: '-200', actual: '0', combined: '-200' }, TECH_SERVICE: { estimated: '-2', actual: '0', combined: '-2' } },
        });
      }
    }
    for (let i = 0; i < rows.length; i += 5000) await env.deps.db.profitDaily.createMany({ data: rows.slice(i, i + 5000) });
    await seedPlans(env, Array.from({ length: 30 }, (_, i) => ({ storeId, planId: `PL${i}`, spend: '100', gmv: '300', actualRoi: '3', breakevenRoi: '4', verdict: i % 3 === 0 ? 'LOSS' : 'PROFIT', estimatedLoss: '25', lossPer100: '25' })));
  }
}

async function p95(label: string, fn: () => Promise<unknown>, n = 5): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const v = times[Math.ceil(0.95 * n) - 1] as number;
  console.log(`dashboard.perf ${label} p95=${Math.round(v)}ms`);
  return v;
}

describe.skipIf(!RUN)('看板性能（006 T061、SC-003）', () => {
  it('20 店 × 90 天：六个视图各自完整的数据准备 p95 ≤ 3 秒', async () => {
    const env = await makeDashEnv(STORES);
    const t0 = performance.now();
    await seedBulk(env);
    console.log(`dashboard.perf seeded in ${Math.round(performance.now() - t0)}ms`);
    const open = (view: Parameters<typeof openDashboard>[3]['view'], extra: Record<string, string> = {}) => openDashboard(env.deps, env.who, { ...RANGE, ...extra }, { view, now: NOW });
    const page = async (view: Parameters<typeof openDashboard>[3]['view'], render: (ctx: DashboardContext) => Promise<unknown>, extra: Record<string, string> = {}) => {
      const ctx = await open(view, extra);
      await Promise.all([render(ctx), collectAlerts(env.deps, ctx)]);
    };
    const results = {
      breakeven: await p95('breakeven', () => page('breakeven', (c) => getBreakevenView(env.deps, c))),
      overview: await p95('overview', () => page('overview', (c) => getOverviewView(env.deps, c))),
      products: await p95('products', () => page('products', (c) => getProductRank(env.deps, c))),
      stores: await p95('stores', () => page('stores', (c) => getStoresOverview(env.deps, c))),
      funnel: await p95('funnel', () => page('funnel', (c) => getFunnelView(env.deps, c))),
      drilldown: await p95('drilldown', async () => {
        const ctx = await open('detail', { stores: env.stores[0] as string });
        await getProductDrilldown(env.deps, ctx, env.stores[0] as string, 'P1');
      }),
    };
    expect(Object.entries(results).filter(([, ms]) => ms > 3000)).toEqual([]);
  }, 600_000);
});
