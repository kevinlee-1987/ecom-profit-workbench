import { getSellerFeeStatus } from '../../costs/services/seller-fee-status.js';
import { summary } from '../../profit/services/profit-query.service.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { evaluateAlerts } from '../alerts.js';
import { syncStatusByStore } from '../repo/sync.repo.js';
import type { AlertSet, MissingProduct } from '../types.js';

/**
 * 汇总各来源交给 evaluateAlerts（006 T036、research R6）：003 SyncStatus、001 Store、004 面单包材设置、
 * 005 成本覆盖率与缺失商品、RunSnapshot 中的重算状态。已经算过 summary 的页面可以把覆盖率传进来，避免重复查询。
 */
export async function collectAlerts(
  deps: DashboardDeps,
  ctx: DashboardContext,
  coverage?: { costCoverage: string | null; missingCostProducts: MissingProduct[] },
): Promise<AlertSet> {
  const ids = ctx.scope.storeIds;
  let cov = coverage;
  if (!cov) {
    const s = await summary(deps, ctx.tenantScope, { storeIds: ids, from: ctx.filter.from, to: ctx.filter.to, dateBasis: ctx.filter.basis }, queryOpts(ctx));
    cov = { costCoverage: s.costCoverage, missingCostProducts: s.missingCostProducts };
  }
  const [sync, fees] = await Promise.all([
    syncStatusByStore(deps.db, ctx.tenantScope, ids),
    Promise.all(ids.map((id) => getSellerFeeStatus(deps, ctx.tenantScope, id, ctx.now).then((r) => [id, r.configured] as const))),
  ]);
  const configured = new Map(fees);
  const byId = new Map(ctx.scope.stores.map((s) => [s.id, s]));
  return evaluateAlerts(
    {
      stores: ids.flatMap((id) => {
        const s = byId.get(id);
        if (!s) return [];
        return [{ storeId: id, storeName: s.name, syncEnabled: s.syncEnabled, boundAt: s.boundAt, sync: sync.get(id) ?? [], sellerFeeConfigured: configured.get(id) ?? false, rebuilding: ctx.runs[id]?.rebuilding ?? false }];
      }),
      costCoverage: cov.costCoverage,
      missingProducts: cov.missingCostProducts,
      canWrite: ctx.scope.canWrite,
    },
    ctx.now,
  );
}
