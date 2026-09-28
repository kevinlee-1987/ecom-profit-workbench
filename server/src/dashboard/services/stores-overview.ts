import { storesOverview } from '../../profit/services/profit-query.service.js';
import { D } from '../../shared/decimal.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { platformLabelOf } from '../platform-labels.js';
import { evaluateAlerts } from '../alerts.js';
import { syncStatusByStore } from '../repo/sync.repo.js';

/**
 * 多店汇总（006 US5、T048、data-model C7）：每店一行 + 合计行；金额求和、利润率用合计重新相除（FR-025）；
 * 暂停同步的店铺照常返回数据并标注。
 */
export async function getStoresOverview(deps: DashboardDeps, ctx: DashboardContext) {
  const f = ctx.filter;
  const ids = ctx.scope.storeIds;
  const [o, sync] = await Promise.all([
    storesOverview(deps, ctx.tenantScope, { storeIds: ids, from: f.from, to: f.to, dateBasis: f.basis, window: f.window }, queryOpts(ctx)),
    syncStatusByStore(deps.db, ctx.tenantScope, ids),
  ]);
  const byId = new Map(ctx.scope.stores.map((s) => [s.id, s]));
  const status = evaluateAlerts(
    {
      stores: ids.flatMap((id) => {
        const s = byId.get(id);
        return s ? [{ storeId: id, storeName: s.name, syncEnabled: s.syncEnabled, boundAt: s.boundAt, sync: sync.get(id) ?? [], sellerFeeConfigured: true, rebuilding: false }] : [];
      }),
      costCoverage: null,
      missingProducts: [],
      canWrite: ctx.scope.canWrite,
    },
    ctx.now,
  );
  const st = new Map(status.stores.map((s) => [s.storeId, s]));
  // 没有利润结果的店铺（首次同步中）也显示一行，金额为 0
  const rowsById = new Map(o.rows.map((r) => [r.storeId, r]));
  const zero = { rebuilding: false, orderCount: 0, settledOrderCount: 0, income: '0.0000', settledIncome: '0.0000', settledIncomeRatio: null, estimatedProfit: '0.0000', actualProfit: '0.0000', combinedProfit: '0.0000', margin: null, lossPlanCount: 0 };
  const rows = ids.map((id) => ({
    ...zero,
    ...rowsById.get(id),
    storeId: id,
    storeName: byId.get(id)?.name ?? '',
    platformLabel: (() => {
      const s = byId.get(id);
      return s ? platformLabelOf(s) : '';
    })(),
    syncPaused: st.get(id)?.syncPaused ?? false,
    syncStale: (st.get(id)?.syncStale.length ?? 0) > 0,
    firstSyncPending: st.get(id)?.firstSyncPending ?? false,
  }));
  const SORTS = ['combinedProfit', 'income', 'margin', 'lossPlanCount'] as const;
  const key: (typeof SORTS)[number] = (SORTS as readonly string[]).includes(f.sort) ? (f.sort as (typeof SORTS)[number]) : 'combinedProfit';
  rows.sort((a, b) => {
    if (key === 'lossPlanCount') return f.order === 'desc' ? b.lossPlanCount - a.lossPlanCount : a.lossPlanCount - b.lossPlanCount;
    const x = a[key];
    const y = b[key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return f.order === 'desc' ? D(y).comparedTo(x) : D(x).comparedTo(y);
  });
  const { byFeeKind: _f, ...totals } = o.totals;
  return { rows, totals };
}

export type StoresOverviewView = Awaited<ReturnType<typeof getStoresOverview>>;
