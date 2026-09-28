import { loadDashboardSnapshot, systemDashboardScope, type DashboardContext, type DashboardDeps } from '../dashboard/access.js';
import { parseFilter } from '../dashboard/filter.js';
import { collectAlerts } from '../dashboard/services/alerts.service.js';
import { getBreakevenView } from '../dashboard/services/breakeven-view.js';
import { getFunnelView } from '../dashboard/services/funnel.js';
import { getOverviewView } from '../dashboard/services/overview-view.js';
import { products, variance } from '../profit/services/profit-query.service.js';
import type { CheckInput, StoreCheckInput } from './types.js';
import { displayLabel } from '../platforms/index.js';

/**
 * 体检的输入（007 T022、research R2）：全部来自 006 的只读查询层，保证体检数字与看板一致。
 * worker 中没有会话，用 systemDashboardScope 构造范围（只含 ACTIVE 店铺，可查看范围照常按套餐）；
 * 一次读取 RunSnapshot，本期、对比期的所有查询都用它。
 */
export interface Period {
  from: string;
  to: string;
  days: number;
}

const KIND_LABEL: Record<string, string> = { ORDER: '订单报表', BILL: '资金报表', PROMO: '推广报表', PRODUCT: '商品报表' };
const FEE_LABEL: Record<string, string> = {
  GOODS_COST: '商品成本', TECH_SERVICE: '技术服务费', COMMISSION: '佣金', SHIPPING_INSURANCE: '运费险', WAYBILL: '面单',
  PACKAGING: '包材赠品', PROMO: '推广费', REFUND_LOSS_EST: '预估退款损失', REFUND_REVERSAL: '退款冲回', OTHER: '其他费用',
};

/** 单店、指定日期范围的看板上下文（复用同一个 RunSnapshot） */
function subContext(base: DashboardContext, storeId: string, range: { from: string; to: string }, window: number): DashboardContext {
  return {
    ...base,
    scope: { ...base.scope, storeIds: [storeId] },
    runs: { [storeId]: base.runs[storeId] ?? { activeRunId: null, rebuilding: false } },
    filter: { ...base.filter, stores: [storeId], preset: 'custom', from: range.from, to: range.to, window: window as DashboardContext['filter']['window'], page: 1, pageSize: 100_000 },
  };
}

export async function gatherInputs(deps: DashboardDeps, tenantId: string, storeIds: readonly string[] | 'all', period: Period, compare: { from: string; to: string } | null, now: Date): Promise<{ input: CheckInput; storeIds: string[]; storeNames: Map<string, string>; storePlatforms: Map<string, string>; rebuildingStoreIds: string[] }> {
  const scope = await systemDashboardScope(deps, tenantId, storeIds === 'all' ? undefined : storeIds);
  const tenantScope = { tenantId };
  const visible = { visibleFrom: scope.visibleFrom, visibleDays: scope.visibleDays };
  const { filter } = parseFilter({ from: period.from, to: period.to }, { view: 'overview', visibleFrom: null, visibleDays: null, now });
  const base: DashboardContext = { filter, clampedFrom: false, errors: [], scope, tenantScope, runs: await loadDashboardSnapshot(deps.db, tenantScope, scope.storeIds), visible, now };
  const window = period.days <= 7 ? 7 : 30;
  const names = new Map(scope.stores.map((s) => [s.id, s.name]));
  // 店铺所在平台的显示名（009）：报告和发给模型的内容都保留平台
  const platforms = new Map(scope.stores.map((s) => [s.id, displayLabel(s.platform, s.shopType)]));

  const stores: StoreCheckInput[] = [];
  for (const storeId of scope.storeIds) {
    const ctx = subContext(base, storeId, period, window);
    const cmpCtx = compare ? subContext(base, storeId, compare, window) : null;
    const [ov, cmpOv, prods, be, funnel, cmpFunnel, alerts, vr, promoCount, dailyCount] = await Promise.all([
      getOverviewView(deps, ctx),
      cmpCtx ? getOverviewView(deps, cmpCtx) : null,
      products(deps, tenantScope, { storeIds: [storeId], from: period.from, to: period.to }, { runs: ctx.runs, visible }, 'all'),
      getBreakevenView(deps, ctx),
      getFunnelView(deps, ctx),
      cmpCtx ? getFunnelView(deps, cmpCtx) : null,
      collectAlerts(deps, ctx),
      variance(deps, tenantScope, { storeId, from: period.from, to: period.to }, { runs: ctx.runs, visible }),
      deps.db.promoDaily.count({ where: { tenantId, storeId, bizDate: { gte: new Date(`${period.from}T00:00:00Z`), lte: new Date(`${period.to}T00:00:00Z`) } } }),
      deps.db.productDaily.count({ where: { tenantId, storeId, bizDate: { gte: new Date(`${period.from}T00:00:00Z`), lte: new Date(`${period.to}T00:00:00Z`) } } }),
    ]);
    const alert = alerts.stores.find((s) => s.storeId === storeId);
    const name = (id: string, n: string | null) => n ?? id;
    const funnelRows = funnel.rows.filter((r) => r.visitors !== null);
    const sum = (rows: typeof funnel.rows, k: 'visitors' | 'paidBuyers' | 'paidOrders' | 'refundOrders') => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
    stores.push({
      storeId,
      storeName: names.get(storeId) ?? storeId,
      hasAnyData: ov.totals.orderCount > 0 || be.plans.length > 0 || dailyCount > 0,
      current: { income: ov.totals.income, combinedProfit: ov.totals.combinedProfit, margin: ov.totals.margin },
      compare: cmpOv ? { income: cmpOv.totals.income, combinedProfit: cmpOv.totals.combinedProfit } : null,
      products: prods.items.map((p) => ({ productId: p.productId, name: name(p.productId, p.productName), income: p.income, combinedProfit: p.combinedProfit })),
      costCoverage: ov.costCoverage,
      missingCostProductCount: new Set(ov.missingCostProducts.map((m) => m.productId)).size,
      sellerFeeMissing: alert?.sellerFeeMissing ?? false,
      hasPromoData: promoCount > 0,
      plans: be.plans.map((p) => ({ planId: p.planId, name: p.planName, spend: p.spend, actualRoi: p.actualRoi, breakevenRoi: p.breakevenRoi, verdict: p.verdict, estimatedLoss: p.estimatedLoss, suggestedMinRoi: p.suggestedMinRoi })),
      lossWithoutPromoProducts: be.products.filter((p) => p.flag === 'LOSS_WITHOUT_PROMO').map((p) => ({ productId: p.productId, name: name(p.productId, p.productName), prePromoMargin: p.prePromoMargin })),
      funnel: dailyCount === 0 ? null : funnelRows.map((r) => ({ productId: r.productId, name: name(r.productId, r.productName), visitors: r.visitors ?? 0, paidBuyers: r.paidBuyers ?? 0 })),
      funnelCompare: cmpFunnel && cmpFunnel.rows.some((r) => r.visitors !== null) ? { visitors: sum(cmpFunnel.rows, 'visitors'), paidBuyers: sum(cmpFunnel.rows, 'paidBuyers') } : null,
      refunds: funnel.rows.filter((r) => r.paidOrders > 0).map((r) => ({ productId: r.productId, name: name(r.productId, r.productName), orders: r.paidOrders, refundOrders: r.refundOrders })),
      refundCompare: cmpFunnel && sum(cmpFunnel.rows, 'paidOrders') > 0 ? { orders: sum(cmpFunnel.rows, 'paidOrders'), refundOrders: sum(cmpFunnel.rows, 'refundOrders') } : null,
      syncStale: (alert?.syncStale ?? []).map((k) => ({ kind: k.kind, kindLabel: KIND_LABEL[k.kind] ?? k.kind, lastSuccessAt: k.lastSuccessAt })),
      variance: Object.entries(vr.byFeeKind)
        .filter(([k]) => k !== 'INCOME')
        .map(([k, v]) => ({ feeKind: k, label: FEE_LABEL[k] ?? k, estimated: v.estimated, actual: v.actual })),
      rebuilding: ctx.runs[storeId]?.rebuilding ?? false,
    });
  }
  const rebuildingStoreIds = scope.storeIds.filter((id) => base.runs[id]?.rebuilding);
  return { input: { periodDays: period.days, hasCompare: compare !== null, stores }, storeIds: scope.storeIds, storeNames: names, storePlatforms: platforms, rebuildingStoreIds };
}
