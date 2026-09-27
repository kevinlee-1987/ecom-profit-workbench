import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { D, type Dec } from '../../shared/decimal.js';
import { HttpError, notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { ProfitDeps } from '../deps.js';
import { getRunState } from '../repo/order-profit.repo.js';

/**
 * 利润读服务（005 T041、T051、T061；contracts/profit-api.md）。金额与比率一律以字符串输出，完整精度，由前端格式化。
 * 只读当前生效 run 的结果；重建中时 rebuilding = true、数值仍是旧结果（US5-2）。
 * 006 会在此基础上扩充（RunSnapshot、按店分行、搜索、SKU 汇总，005 T086、T087）。
 */
type Deps = Pick<ProfitDeps, 'db' | 'stores'>;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const m4 = (d: Dec) => d.toFixed(4);
const dec = (v: { toString(): string } | null | undefined) => (v === null || v === undefined ? null : D(v.toString()));

function validate<T>(schema: z.ZodType<T>, q: unknown): T {
  const r = schema.safeParse(q);
  if (!r.success) throw new HttpError(400, 'VALIDATION', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  return r.data;
}

export interface RunInfo {
  storeId: string;
  runId: string;
  rebuilding: boolean;
}

/** 解析请求的店铺（缺省为该租户全部店铺），每家都必须属于该租户（否则 404），并取各自生效的 run */
export async function resolveRuns(deps: Deps, scope: TenantScope, storeIds?: readonly string[]): Promise<RunInfo[]> {
  const ids = storeIds && storeIds.length > 0 ? [...new Set(storeIds)] : (await deps.stores.listStores(scope)).map((s) => s.storeId);
  const out: RunInfo[] = [];
  for (const storeId of ids) {
    if (!(await deps.stores.getBinding(scope, storeId))) throw notFoundError('店铺');
    const s = await getRunState(deps.db, scope, storeId);
    if (s) out.push({ storeId, runId: s.activeRunId, rebuilding: s.rebuildingRunId !== null });
  }
  return out;
}

const runFilter = (runs: readonly RunInfo[]): Prisma.ProfitDailyWhereInput[] => runs.map((r) => ({ storeId: r.storeId, runId: r.runId }));

/** 周从周一开始；月为 YYYY-MM */
export function bucketOf(d: string, granularity: 'day' | 'week' | 'month'): string {
  if (granularity === 'day') return d;
  if (granularity === 'month') return d.slice(0, 7);
  const t = day(d);
  const monday = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 86_400_000);
  return ymd(monday);
}

type FeeTotals = Record<string, { estimated: Dec; actual: Dec; combined: Dec }>;
function addFees(acc: FeeTotals, byFeeKind: unknown): void {
  for (const [k, v] of Object.entries((byFeeKind ?? {}) as Record<string, { estimated: string; actual: string; combined: string }>)) {
    const cur = acc[k] ?? { estimated: D(0), actual: D(0), combined: D(0) };
    acc[k] = { estimated: cur.estimated.plus(v.estimated), actual: cur.actual.plus(v.actual), combined: cur.combined.plus(v.combined) };
  }
}
const feesOut = (acc: FeeTotals) => Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, { estimated: m4(v.estimated), actual: m4(v.actual), combined: m4(v.combined) }]));

const summaryQuery = z.object({
  storeIds: z.array(z.string().min(1)).max(50).optional(),
  from: date,
  to: date,
  dateBasis: z.enum(['ORDER_DATE', 'SETTLEMENT_DATE']).default('ORDER_DATE'),
  granularity: z.enum(['day', 'week', 'month']).default('day'),
});

/** GET /api/profit/summary */
export async function summary(deps: Deps, scope: TenantScope, query: z.input<typeof summaryQuery>) {
  const q = validate(summaryQuery, query);
  const runs = await resolveRuns(deps, scope, q.storeIds);
  const empty = { rebuilding: false, series: [], costCoverage: null, missingCostProducts: [], unmatchedBillTotal: '0.0000', unallocatedPromoTotal: '0.0000' };
  if (runs.length === 0) return empty;
  const range = { gte: day(q.from), lte: day(q.to) };
  const rows = await deps.db.profitDaily.findMany({ where: { tenantId: scope.tenantId, dateBasis: q.dateBasis, bizDate: range, OR: runFilter(runs) } });

  const buckets = new Map<string, { income: Dec; costedIncome: Dec; estimated: Dec; actual: Dec; combined: Dec; orderCount: number; fees: FeeTotals }>();
  let income = D(0);
  let costed = D(0);
  for (const r of rows) {
    const b = bucketOf(ymd(r.bizDate), q.granularity);
    const cur = buckets.get(b) ?? { income: D(0), costedIncome: D(0), estimated: D(0), actual: D(0), combined: D(0), orderCount: 0, fees: {} };
    cur.income = cur.income.plus(r.income.toString());
    cur.costedIncome = cur.costedIncome.plus(r.costedIncome.toString());
    cur.estimated = cur.estimated.plus(r.estimatedProfit.toString());
    cur.actual = cur.actual.plus(r.actualProfit.toString());
    cur.combined = cur.combined.plus(r.combinedProfit.toString());
    cur.orderCount += r.orderCount;
    addFees(cur.fees, r.byFeeKind);
    buckets.set(b, cur);
    income = income.plus(r.income.toString());
    costed = costed.plus(r.costedIncome.toString());
  }

  const storeIds = runs.map((r) => r.storeId);
  const [unmatched, unallocated] = await Promise.all([
    deps.db.unmatchedBillFlow.aggregate({ where: { tenantId: scope.tenantId, storeId: { in: storeIds }, bizDate: range }, _sum: { amount: true } }),
    deps.db.unallocatedPromo.aggregate({ where: { tenantId: scope.tenantId, storeId: { in: storeIds }, bizDate: range }, _sum: { amount: true } }),
  ]);
  return {
    rebuilding: runs.some((r) => r.rebuilding),
    series: [...buckets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([bucket, v]) => ({
        bucket,
        orderCount: v.orderCount,
        income: m4(v.income),
        estimatedProfit: m4(v.estimated),
        actualProfit: m4(v.actual),
        combinedProfit: m4(v.combined),
        byFeeKind: feesOut(v.fees),
      })),
    costCoverage: income.isZero() ? null : costed.div(income).toFixed(8),
    missingCostProducts: (await missingCostSkusForRuns(deps, scope, runs, q.from, q.to)).map((m) => ({
      storeId: m.storeId,
      productId: m.productId,
      skuId: m.skuId,
      merchantCode: m.merchantCode,
      orderCount: m.orderCount,
    })),
    unmatchedBillTotal: m4(dec(unmatched._sum.amount) ?? D(0)),
    unallocatedPromoTotal: m4(dec(unallocated._sum.amount) ?? D(0)),
  };
}

const productsQuery = z.object({
  storeIds: z.array(z.string().min(1)).max(50).optional(),
  from: date,
  to: date,
  dateBasis: z.enum(['ORDER_DATE', 'SETTLEMENT_DATE']).default('ORDER_DATE'),
  sort: z.enum(['profit', 'margin']).default('profit'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET /api/profit/products：每个商品的成交额、预估/实际/综合利润、利润率，按利润或利润率排序 */
export async function products(deps: Deps, scope: TenantScope, query: z.input<typeof productsQuery>) {
  const q = validate(productsQuery, query);
  const runs = await resolveRuns(deps, scope, q.storeIds);
  if (runs.length === 0) return { rebuilding: false, total: 0, items: [] };
  const rows = await deps.db.profitDaily.findMany({
    where: { tenantId: scope.tenantId, dateBasis: q.dateBasis, bizDate: { gte: day(q.from), lte: day(q.to) }, productId: { not: null }, OR: runFilter(runs) },
    select: { productId: true, income: true, estimatedProfit: true, actualProfit: true, combinedProfit: true, costedIncome: true, orderCount: true, costMissingCount: true },
  });
  const acc = new Map<string, { income: Dec; costed: Dec; est: Dec; act: Dec; comb: Dec; orders: number; missing: number }>();
  for (const r of rows) {
    const k = r.productId as string;
    const a = acc.get(k) ?? { income: D(0), costed: D(0), est: D(0), act: D(0), comb: D(0), orders: 0, missing: 0 };
    a.income = a.income.plus(r.income.toString());
    a.costed = a.costed.plus(r.costedIncome.toString());
    a.est = a.est.plus(r.estimatedProfit.toString());
    a.act = a.act.plus(r.actualProfit.toString());
    a.comb = a.comb.plus(r.combinedProfit.toString());
    a.orders += r.orderCount;
    a.missing += r.costMissingCount;
    acc.set(k, a);
  }
  // 利润率 = 综合利润 ÷ 计入利润的成交额（成本缺失订单的成交额不计入分母）
  const items = [...acc.entries()].map(([productId, a]) => ({ productId, a, margin: a.costed.isZero() ? null : a.comb.div(a.costed) }));
  const key = (x: (typeof items)[number]) => (q.sort === 'profit' ? x.a.comb : (x.margin ?? D(q.order === 'desc' ? -Infinity : Infinity)));
  items.sort((x, y) => (q.order === 'desc' ? key(y).comparedTo(key(x)) : key(x).comparedTo(key(y))) || (x.productId < y.productId ? -1 : 1));
  return {
    rebuilding: runs.some((r) => r.rebuilding),
    total: items.length,
    items: items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(({ productId, a, margin }) => ({
      productId,
      orderCount: a.orders,
      costMissingCount: a.missing,
      income: m4(a.income),
      estimatedProfit: m4(a.est),
      actualProfit: m4(a.act),
      combinedProfit: m4(a.comb),
      margin: margin?.toFixed(8) ?? null,
      isLoss: a.comb.isNegative() && !a.comb.isZero(),
    })),
  };
}

const ordersQuery = z.object({
  storeId: z.string().min(1),
  from: date,
  to: date,
  status: z.enum(['ESTIMATED', 'PENDING_SETTLEMENT', 'ACTUAL', 'REVERSED']).optional(),
  costMissing: z.boolean().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET /api/profit/orders：订单利润列表，每条带费用项（source、params），供追溯（FR-008） */
export async function orders(deps: Deps, scope: TenantScope, query: z.input<typeof ordersQuery>) {
  const q = validate(ordersQuery, query);
  const [run] = await resolveRuns(deps, scope, [q.storeId]);
  if (!run) return { rebuilding: false, total: 0, items: [] };
  const where: Prisma.OrderProfitWhereInput = {
    tenantId: scope.tenantId,
    runId: run.runId,
    storeId: run.storeId,
    orderBizDate: { gte: day(q.from), lte: day(q.to) },
    ...(q.status ? { status: q.status } : {}),
    ...(q.costMissing !== undefined ? { costMissing: q.costMissing } : {}),
  };
  const [total, list] = await Promise.all([
    deps.db.orderProfit.count({ where }),
    deps.db.orderProfit.findMany({ where, include: { components: true }, orderBy: [{ orderBizDate: 'desc' }, { orderNo: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
  ]);
  return {
    rebuilding: run.rebuilding,
    total,
    items: list.map((o) => ({
      orderId: o.orderId,
      orderNo: o.orderNo,
      productId: o.productId,
      skuId: o.skuId,
      orderBizDate: ymd(o.orderBizDate),
      settlementBizDate: o.settlementBizDate ? ymd(o.settlementBizDate) : null,
      status: o.status,
      costMissing: o.costMissing,
      promoPending: o.promoPending,
      income: m4(D(o.income.toString())),
      estimatedProfit: m4(D(o.estimatedProfit.toString())),
      actualProfit: o.actualProfit?.toFixed(4) ?? null,
      platformSettlementNet: o.platformSettlementNet?.toFixed(4) ?? null,
      calcVersion: o.calcVersion,
      components: o.components
        .map((c) => ({ feeKind: c.feeKind, basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params }))
        .sort((a, b) => (`${a.basis}|${a.feeKind}` < `${b.basis}|${b.feeKind}` ? -1 : 1)),
    })),
  };
}

/** GET /api/profit/orders/:orderId/events：状态与利润变化历史（FR-018） */
export async function orderEvents(deps: Deps, scope: TenantScope, orderId: string) {
  const order = await deps.db.order.findFirst({ where: { tenantId: scope.tenantId, id: orderId }, select: { id: true } });
  if (!order) throw notFoundError('订单');
  const events = await deps.db.orderProfitEvent.findMany({ where: { tenantId: scope.tenantId, orderId }, orderBy: { at: 'asc' } });
  return { items: events.map((e) => ({ fromStatus: e.fromStatus, toStatus: e.toStatus, reason: e.reason, before: e.before, after: e.after, at: e.at.toISOString() })) };
}

const varianceQuery = z.object({ storeId: z.string().min(1), from: date, to: date, limit: z.coerce.number().int().min(1).max(200).default(20) });

/** GET /api/profit/variance：预估与实际差异最大的订单，以及按费用项汇总的差异（FR-019） */
export async function variance(deps: Deps, scope: TenantScope, query: z.input<typeof varianceQuery>) {
  const q = validate(varianceQuery, query);
  const [run] = await resolveRuns(deps, scope, [q.storeId]);
  if (!run) return { orders: [], byFeeKind: {} };
  const list = await deps.db.orderProfit.findMany({
    where: { tenantId: scope.tenantId, runId: run.runId, storeId: run.storeId, orderBizDate: { gte: day(q.from), lte: day(q.to) }, actualProfit: { not: null }, costMissing: false },
    include: { components: { select: { feeKind: true, basis: true, amount: true } } },
  });
  const byKind: Record<string, { estimated: Dec; actual: Dec }> = {};
  const rows = list.map((o) => {
    for (const c of o.components) {
      const cur = byKind[c.feeKind] ?? { estimated: D(0), actual: D(0) };
      if (c.basis === 'ESTIMATED') cur.estimated = cur.estimated.plus(c.amount.toString());
      else cur.actual = cur.actual.plus(c.amount.toString());
      byKind[c.feeKind] = cur;
    }
    const est = D(o.estimatedProfit.toString());
    const act = D((o.actualProfit as NonNullable<typeof o.actualProfit>).toString());
    return { orderId: o.orderId, orderNo: o.orderNo, productId: o.productId, estimatedProfit: est, actualProfit: act, diff: act.minus(est) };
  });
  rows.sort((a, b) => b.diff.abs().comparedTo(a.diff.abs()) || (a.orderNo < b.orderNo ? -1 : 1));
  return {
    orders: rows.slice(0, q.limit).map((r) => ({ ...r, estimatedProfit: m4(r.estimatedProfit), actualProfit: m4(r.actualProfit), diff: m4(r.diff) })),
    byFeeKind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, { estimated: m4(v.estimated), actual: m4(v.actual), diff: m4(v.actual.minus(v.estimated)) }])),
  };
}

const breakevenQuery = z.object({ storeIds: z.array(z.string().min(1)).max(50).optional(), window: z.coerce.number().pipe(z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30)])).default(7) });

/** GET /api/profit/breakeven：商品保本 ROI 与推广计划盈亏（统计期截止到昨天） */
export async function breakeven(deps: Deps, scope: TenantScope, query: z.input<typeof breakevenQuery>) {
  const q = validate(breakevenQuery, query);
  const runs = await resolveRuns(deps, scope, q.storeIds);
  if (runs.length === 0) return { rebuilding: false, asOfDate: null, products: [], plans: [] };
  const where = { tenantId: scope.tenantId, windowDays: q.window, OR: runs.map((r) => ({ storeId: r.storeId, runId: r.runId })) };
  const [prods, plans] = await Promise.all([
    deps.db.productBreakeven.findMany({ where, orderBy: [{ storeId: 'asc' }, { productId: 'asc' }] }),
    deps.db.planProfitability.findMany({ where, orderBy: [{ storeId: 'asc' }, { planId: 'asc' }] }),
  ]);
  const s = (v: { toString(): string } | null) => (v === null ? null : v.toString());
  return {
    rebuilding: runs.some((r) => r.rebuilding),
    asOfDate: prods[0] ? ymd(prods[0].asOfDate) : plans[0] ? ymd(plans[0].asOfDate) : null,
    products: prods.map((p) => ({
      storeId: p.storeId,
      productId: p.productId,
      income: p.income.toFixed(4),
      prePromoProfit: p.prePromoProfit.toFixed(4),
      prePromoMargin: p.prePromoMargin?.toFixed(8) ?? null,
      breakevenRoi: p.breakevenRoi?.toFixed(8) ?? null,
      flag: p.flag,
      effectiveWindowDays: p.effectiveWindowDays,
      skuDetail: p.skuDetail,
    })),
    plans: plans.map((p) => ({
      storeId: p.storeId,
      planId: p.planId,
      planName: p.planName,
      planType: p.planType,
      spend: p.spend.toFixed(4),
      gmv: p.gmv.toFixed(4),
      actualRoi: p.actualRoi?.toFixed(8) ?? null,
      breakevenRoi: p.breakevenRoi?.toFixed(8) ?? null,
      verdict: p.verdict,
      estimatedLoss: p.estimatedLoss?.toFixed(4) ?? null,
      lossPer100: p.lossPer100?.toFixed(4) ?? null,
      suggestedMinRoi: s(p.suggestedMinRoi),
      lossWithoutPromo: p.lossWithoutPromo,
      productDetail: p.productDetail,
    })),
  };
}

export interface MissingCostSkuRow {
  storeId: string;
  productId: string;
  skuId: string;
  merchantCode: string | null;
  productName: string | null;
  skuSpec: string | null;
  orderCount: number;
  income: string;
}

async function missingCostSkusForRuns(deps: Deps, scope: TenantScope, runs: readonly RunInfo[], from?: string, to?: string): Promise<MissingCostSkuRow[]> {
  if (runs.length === 0) return [];
  const grouped = await deps.db.orderProfit.groupBy({
    by: ['storeId', 'skuId', 'productId', 'merchantCode'],
    where: {
      tenantId: scope.tenantId,
      costMissing: true,
      OR: runs.map((r) => ({ storeId: r.storeId, runId: r.runId })),
      ...(from || to ? { orderBizDate: { ...(from ? { gte: day(from) } : {}), ...(to ? { lte: day(to) } : {}) } } : {}),
    },
    _count: { _all: true },
    _sum: { income: true },
  });
  const catalog = await deps.db.skuCatalog.findMany({
    where: { tenantId: scope.tenantId, storeId: { in: runs.map((r) => r.storeId) }, skuId: { in: grouped.map((g) => g.skuId) } },
    select: { storeId: true, skuId: true, productName: true, skuSpec: true },
  });
  const names = new Map(catalog.map((c) => [`${c.storeId}|${c.skuId}`, c]));
  return grouped
    .map((g) => ({
      storeId: g.storeId,
      productId: g.productId,
      skuId: g.skuId,
      merchantCode: g.merchantCode,
      productName: names.get(`${g.storeId}|${g.skuId}`)?.productName ?? null,
      skuSpec: names.get(`${g.storeId}|${g.skuId}`)?.skuSpec ?? null,
      orderCount: g._count._all,
      income: (dec(g._sum.income) ?? D(0)).toFixed(4),
    }))
    .sort((a, b) => D(b.income).comparedTo(D(a.income)) || b.orderCount - a.orderCount);
}

/** 缺成本的 SKU（004 US3 的数据来源，research R7）：按成交额从高到低 */
export async function missingCostSkus(deps: Deps, scope: TenantScope, storeId: string, from?: string, to?: string): Promise<MissingCostSkuRow[]> {
  return missingCostSkusForRuns(deps, scope, await resolveRuns(deps, scope, [storeId]), from, to);
}
