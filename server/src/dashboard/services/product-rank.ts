import { orders, orderTrace, products, productSkus } from '../../profit/services/profit-query.service.js';
import { queryOpts, STORE_NOT_FOUND, type DashboardContext, type DashboardDeps } from '../access.js';
import { platformLabelOf } from '../platform-labels.js';

/**
 * SKU 利润排行与下钻（006 US4、T042、data-model C6）：排序、分页作用于全部数据；
 * 全部订单都缺成本的商品不参与排序，单独一组。按「店铺 + 商品」分行（多店时不跨店合并）。
 */
export async function getProductRank(deps: DashboardDeps, ctx: DashboardContext) {
  const f = ctx.filter;
  const sort = f.sort === 'margin' ? 'margin' : f.sort === 'income' ? 'income' : 'combinedProfit';
  const r = await products(
    deps,
    ctx.tenantScope,
    { storeIds: ctx.scope.storeIds, from: f.from, to: f.to, dateBasis: f.basis, sort, order: f.order, page: f.page, pageSize: f.pageSize, ...(f.q ? { q: f.q } : {}) },
    queryOpts(ctx),
  );
  const names = new Map(ctx.scope.stores.map((s) => [s.id, s.name]));
  const platformLabels = new Map(ctx.scope.stores.map((s) => [s.id, platformLabelOf(s)]));
  const withName = <T extends { storeId: string }>(x: T) => ({ ...x, storeName: names.get(x.storeId) ?? '', platformLabel: platformLabels.get(x.storeId) ?? '' });
  return { total: r.total, summary: r.summary, page: f.page, pageSize: f.pageSize, rows: r.items.map(withName), costMissing: r.costMissingItems.map(withName) };
}

export type ProductRankView = Awaited<ReturnType<typeof getProductRank>>;

/** 下钻页按路由中的店铺打开看板（stores = 该店），这里再确认一次它在本次请求范围内 */
function assertStore(ctx: DashboardContext, storeId: string): void {
  if (!ctx.scope.storeIds.includes(storeId)) throw STORE_NOT_FOUND();
}

/** 商品下钻：SKU 汇总 + 订单列表 */
export async function getProductDrilldown(deps: DashboardDeps, ctx: DashboardContext, storeId: string, productId: string) {
  assertStore(ctx, storeId);
  const f = ctx.filter;
  const opts = queryOpts(ctx);
  const [skus, list] = await Promise.all([
    productSkus(deps, ctx.tenantScope, { storeId, productId, from: f.from, to: f.to, dateBasis: f.basis }, opts),
    orders(deps, ctx.tenantScope, { storeId, productId, from: f.from, to: f.to, page: f.page, pageSize: f.pageSize }, opts),
  ]);
  return { storeId, productId, productName: skus.productName, skus: skus.items, orders: { total: list.total, items: list.items } };
}

/** 订单追溯：按 (storeId, 平台订单号) */
export async function getOrderTrace(deps: DashboardDeps, ctx: DashboardContext, storeId: string, orderNo: string) {
  assertStore(ctx, storeId);
  return orderTrace(deps, ctx.tenantScope, { storeId, orderNo }, queryOpts(ctx));
}
