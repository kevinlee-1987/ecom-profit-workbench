import { summary, variance } from '../../profit/services/profit-query.service.js';
import { D } from '../../shared/decimal.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { feeLabelsFor, platformLabelOf } from '../platform-labels.js';

/**
 * 利润总览（006 US2、T030、data-model C5）：按日 / 周 / 月的销售额与利润，综合利润是主数字；
 * 店铺层面的未匹配账单流水和未分摊推广费作为单独一行（已计入合计）。数字全部来自 005，看板不自己合成。
 */
export async function getOverviewView(deps: DashboardDeps, ctx: DashboardContext) {
  const f = ctx.filter;
  const s = await summary(deps, ctx.tenantScope, { storeIds: ctx.scope.storeIds, from: f.from, to: f.to, dateBasis: f.basis, granularity: f.granularity }, queryOpts(ctx));
  return {
    granularity: f.granularity,
    basis: f.basis,
    series: s.series,
    totals: s.totals,
    promoPendingOrderCount: s.totals.promoPendingOrderCount,
    costCoverage: s.costCoverage,
    missingCostProducts: s.missingCostProducts,
    storeLevel: { unmatchedBillTotal: s.unmatchedBillTotal, unallocatedPromoTotal: s.unallocatedPromoTotal },
    /** 费用项名称：所选店铺的平台和店铺类型相同时按它的叫法，否则用通用名称（009） */
    feeLabels: feeLabelsFor(selectedStores(ctx)),
  };
}

export type OverviewView = Awaited<ReturnType<typeof getOverviewView>>;

/** 「预估—实际差异」：按店铺读取（005 variance 原样），多店时逐店合并后按差额排序 */
export async function getVarianceView(deps: DashboardDeps, ctx: DashboardContext, limit = 20) {
  const f = ctx.filter;
  const per = await Promise.all(ctx.scope.storeIds.map((storeId) => variance(deps, ctx.tenantScope, { storeId, from: f.from, to: f.to, limit }, queryOpts(ctx)).then((v) => ({ storeId, v }))));
  const orders = per.flatMap(({ storeId, v }) => v.orders.map((o) => ({ ...o, storeId })));
  orders.sort((a, b) => D(b.diff).abs().comparedTo(D(a.diff).abs()) || (a.orderNo < b.orderNo ? -1 : 1));
  const byId = new Map(ctx.scope.stores.map((s) => [s.id, s]));
  return {
    orders: orders.slice(0, limit),
    byStore: per.map(({ storeId, v }) => {
      const s = byId.get(storeId);
      return { storeId, platformLabel: s ? platformLabelOf(s) : '', feeLabels: feeLabelsFor(s ? [s] : []), byFeeKind: v.byFeeKind };
    }),
  };
}

const selectedStores = (ctx: DashboardContext) => ctx.scope.stores.filter((s) => ctx.scope.storeIds.includes(s.id));
