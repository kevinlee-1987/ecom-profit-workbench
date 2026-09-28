import { products } from '../../profit/services/profit-query.service.js';
import { D } from '../../shared/decimal.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { orderConv, payConv, refundRate } from '../ratios.js';
import { productDailyTotals, refundOrderCounts } from '../repo/funnel.repo.js';
import { platformLabelOf } from '../platform-labels.js';

/**
 * 商品漏斗与利润同表（006 US6、T054、data-model C8、research R10）：访客 → 下单 → 支付 → 退款。
 * 退款率的分母是支付订单数（005 ProfitDaily 的订单数，与退款单数同为按下单日、同一批订单）。
 * 缺少商品日数据时漏斗字段为 null（页面显示「暂无数据」）；分母为 0 时比率为 null（显示「—」）。
 */
export async function getFunnelView(deps: DashboardDeps, ctx: DashboardContext) {
  const f = ctx.filter;
  const ids = ctx.scope.storeIds;
  // 取全部商品的利润（按下单日口径，与漏斗同一批订单），再与漏斗数据合并后排序分页
  const [p, daily, refunds] = await Promise.all([
    products(deps, ctx.tenantScope, { storeIds: ids, from: f.from, to: f.to, dateBasis: 'ORDER_DATE' }, queryOpts(ctx), 'all'),
    productDailyTotals(deps.db, ctx.tenantScope, ids, f.from, f.to),
    refundOrderCounts(deps.db, ctx.tenantScope, ids, f.from, f.to),
  ]);
  const profitRows = [...p.items, ...p.costMissingItems];
  const names = new Map(ctx.scope.stores.map((s) => [s.id, s.name]));
  const platformLabels = new Map(ctx.scope.stores.map((s) => [s.id, platformLabelOf(s)]));
  const keys = new Set([...profitRows.map((p) => `${p.storeId}|${p.productId}`), ...daily.keys()]);
  const profitByKey = new Map(profitRows.map((p) => [`${p.storeId}|${p.productId}`, p]));

  const rows = [...keys].map((k) => {
    const [storeId, productId] = k.split('|') as [string, string];
    const p = profitByKey.get(k);
    const d = daily.get(k) ?? null;
    const paidOrders = p?.orderCount ?? 0;
    const refundOrders = refunds.get(k) ?? 0;
    return {
      storeId,
      storeName: names.get(storeId) ?? '',
      platformLabel: platformLabels.get(storeId) ?? '',
      productId,
      productName: p?.productName ?? null,
      visitors: d?.visitors ?? null,
      orderBuyers: d?.orderBuyers ?? null,
      paidBuyers: d?.paidBuyers ?? null,
      paidUnits: d?.paidUnits ?? null,
      paidAmount: d ? D(d.paidAmount).toFixed(4) : null,
      paidOrders,
      refundOrders,
      orderConv: d ? orderConv(d.orderBuyers, d.visitors) : null,
      payConv: d ? payConv(d.paidBuyers, d.visitors) : null,
      refundRate: refundRate(refundOrders, paidOrders),
      combinedProfit: p?.combinedProfit ?? '0.0000',
      margin: p?.margin ?? null,
      isLoss: p?.isLoss ?? false,
    };
  });

  // 排序字段不在白名单内（例如其他看板的筛选条件）时回退为访客
  const SORTS = ['visitors', 'payConv', 'combinedProfit', 'margin'] as const;
  const key: (typeof SORTS)[number] = (SORTS as readonly string[]).includes(f.sort) ? (f.sort as (typeof SORTS)[number]) : 'visitors';
  const val = (r: (typeof rows)[number]) => {
    const v = r[key];
    return v === null ? null : D(v);
  };
  rows.sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x === null || y === null) return x === y ? (a.productId < b.productId ? -1 : 1) : x === null ? 1 : -1;
    return (f.order === 'desc' ? y.comparedTo(x) : x.comparedTo(y)) || (a.productId < b.productId ? -1 : 1);
  });
  return { total: rows.length, page: f.page, pageSize: f.pageSize, rows: rows.slice((f.page - 1) * f.pageSize, f.page * f.pageSize) };
}

export type FunnelView = Awaited<ReturnType<typeof getFunnelView>>;
