import { breakeven } from '../../profit/services/profit-query.service.js';
import { D } from '../../shared/decimal.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { todayRealtime, type RealtimeRow } from '../repo/promo-realtime.repo.js';
import { isPlatform, platform } from '../../platforms/index.js';
import { platformLabelOf } from '../platform-labels.js';

/**
 * 保本 ROI 看板（006 US1、T024、data-model C4）：005 的保本结果原样展示，只附加店铺名和今日实时快照。
 * 亏钱计划 = verdict ∈ {LOSS, SPEND_NO_SALES}；默认按估算亏损降序，可按每 100 元亏损排序。
 * 实时快照只附加在计划行上，不改任何值、不参与合计（FR-010）。只读：不提供任何修改出价、暂停计划的入口（FR-005）。
 */
export const LOSS_VERDICTS = ['LOSS', 'SPEND_NO_SALES'] as const;

export async function getBreakevenView(deps: DashboardDeps, ctx: DashboardContext) {
  const [r, realtime] = await Promise.all([
    breakeven(deps, ctx.tenantScope, { storeIds: ctx.scope.storeIds, window: ctx.filter.window }, queryOpts(ctx)),
    todayRealtime(deps.db, ctx.tenantScope, ctx.scope.storeIds, ctx.now),
  ]);
  const names = new Map(ctx.scope.stores.map((s) => [s.id, s.name]));
  const platformLabels = new Map(ctx.scope.stores.map((s) => [s.id, platformLabelOf(s)]));
  // 计划类型的名称来自店铺所在平台的注册表（009）；不认识的类型原样显示
  const platformOfStore = new Map(ctx.scope.stores.map((s) => [s.id, s.platform]));
  const planTypeLabel = (storeId: string, planType: string) => {
    const p = platformOfStore.get(storeId);
    return (p && isPlatform(p) ? platform(p).planTypes.find((t) => t.value === planType)?.label : undefined) ?? planType;
  };
  const rt = new Map<string, RealtimeRow>(realtime.map((x) => [`${x.storeId}|${x.planId}`, x]));
  const plans = r.plans.map((p) => {
    const x = rt.get(`${p.storeId}|${p.planId}`);
    return { ...p, storeName: names.get(p.storeId) ?? '', platformLabel: platformLabels.get(p.storeId) ?? '', planTypeLabel: planTypeLabel(p.storeId, p.planType), realtime: x ? { spend: x.spend, gmv: x.gmv, capturedAt: x.capturedAt } : null };
  });
  const key = ctx.filter.sort === 'lossPer100' ? 'lossPer100' : 'estimatedLoss';
  const lossPlans = plans
    .filter((p) => (LOSS_VERDICTS as readonly string[]).includes(p.verdict))
    .sort((a, b) => {
      const x = a[key];
      const y = b[key];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return D(y).comparedTo(x) || (a.planId < b.planId ? -1 : 1);
    });
  return {
    asOfDate: r.asOfDate,
    window: ctx.filter.window,
    lossPlans,
    plans,
    products: r.products.map((p) => ({ ...p, storeName: names.get(p.storeId) ?? '', platformLabel: platformLabels.get(p.storeId) ?? '' })),
  };
}

export type BreakevenView = Awaited<ReturnType<typeof getBreakevenView>>;
