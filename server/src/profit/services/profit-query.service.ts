import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { D, type Dec } from '../../shared/decimal.js';
import { HttpError, notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { VisibleRange } from '../../shared/visible-range.js';
import { commonFeeLabel, displayLabel, platform as platformOf } from '../../platforms/index.js';
import type { ProfitDeps } from '../deps.js';

/**
 * 利润读服务（005 T041、T051、T061、T083、T086、T087；contracts/profit-api.md、006 contracts/dashboard-api.md 第 2 节）。
 * 金额与比率一律以字符串输出，完整精度，由前端格式化。
 * - 只读当前生效 run 的结果；重建中时 rebuilding = true、数值仍是旧结果（US5-2）
 * - 传入 `runs`（RunSnapshot）时按快照中的 run 读取，同一次请求的多次查询不会读到新旧混合的结果（006 research R4）
 * - 日期范围按套餐可查看范围截取：from = max(from, visibleFrom)，响应带 visibleFrom、clampedFrom（001 FR-023）
 */
type Deps = Pick<ProfitDeps, 'db' | 'stores' | 'visible'>;

/** 一次请求开始时读取的各店生效 run；没有利润结果的店铺 activeRunId 为 null */
export type RunSnapshot = Readonly<Record<string, { activeRunId: string | null; rebuilding: boolean }>>;

export interface QueryOptions {
  runs?: RunSnapshot;
  /** 调用方已经读过套餐范围时传入，避免重复查询 */
  visible?: VisibleRange;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD');
const basisField = z.enum(['ORDER_DATE', 'SETTLEMENT_DATE']).default('ORDER_DATE');
const storeIdsField = z.array(z.string().min(1)).max(50).optional();
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const m4 = (d: Dec) => d.toFixed(4);
const dec = (v: { toString(): string } | null | undefined) => (v === null || v === undefined ? null : D(v.toString()));
const ratio = (num: Dec, den: Dec) => (den.isZero() ? null : num.div(den).toFixed(8));
const isLoss = (d: Dec) => d.isNegative() && !d.isZero();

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

/** 所选店铺（缺省为该租户全部店铺）必须都属于该租户（否则 404）；一次查询读出各店的 StoreProfitState */
export async function loadRunSnapshot(deps: Pick<Deps, 'db' | 'stores'>, scope: TenantScope, storeIds?: readonly string[]): Promise<RunSnapshot> {
  const ids = storeIds && storeIds.length > 0 ? [...new Set(storeIds)] : (await deps.stores.listStores(scope)).map((s) => s.storeId);
  for (const id of ids) if (!(await deps.stores.getBinding(scope, id))) throw notFoundError('店铺');
  const states = await deps.db.storeProfitState.findMany({ where: { tenantId: scope.tenantId, storeId: { in: ids } } });
  const byId = new Map(states.map((s) => [s.storeId, s]));
  return Object.fromEntries(ids.map((id) => [id, { activeRunId: byId.get(id)?.activeRunId ?? null, rebuilding: (byId.get(id)?.rebuildingRunId ?? null) !== null }]));
}

/** 按快照取所选店铺的 run；没传快照时现读。快照中没有的店铺按不存在处理（404） */
export async function resolveRuns(deps: Pick<Deps, 'db' | 'stores'>, scope: TenantScope, storeIds?: readonly string[], runs?: RunSnapshot): Promise<RunInfo[]> {
  const snap = runs ?? (await loadRunSnapshot(deps, scope, storeIds));
  const ids = storeIds && storeIds.length > 0 ? [...new Set(storeIds)] : Object.keys(snap);
  const out: RunInfo[] = [];
  for (const storeId of ids) {
    const s = snap[storeId];
    if (!s) throw notFoundError('店铺');
    if (s.activeRunId) out.push({ storeId, runId: s.activeRunId, rebuilding: s.rebuilding });
  }
  return out;
}

interface Range {
  from: string;
  to: string;
  visibleFrom: string | null;
  clampedFrom: boolean;
}

/** from 早于套餐可查看的最早日期时截取（数据仍保存，升级后即可查看） */
async function clampRange(deps: Pick<Deps, 'visible'>, scope: TenantScope, from: string, to: string, opts: QueryOptions): Promise<Range & { visibleDays: number | null }> {
  if (from > to) throw new HttpError(400, 'VALIDATION', 'from 不能晚于 to');
  const v = opts.visible ?? (await deps.visible.get(scope));
  const clamped = v.visibleFrom !== null && from < v.visibleFrom;
  return { from: clamped ? (v.visibleFrom as string) : from, to, visibleFrom: v.visibleFrom, clampedFrom: clamped, visibleDays: v.visibleDays };
}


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

interface Totals {
  orderCount: number;
  settledOrderCount: number;
  promoPendingCount: number;
  costMissingCount: number;
  income: Dec;
  costedIncome: Dec;
  settledIncome: Dec;
  estimated: Dec;
  actual: Dec;
  combined: Dec;
  fees: FeeTotals;
}
const newTotals = (): Totals => ({ orderCount: 0, settledOrderCount: 0, promoPendingCount: 0, costMissingCount: 0, income: D(0), costedIncome: D(0), settledIncome: D(0), estimated: D(0), actual: D(0), combined: D(0), fees: {} });

type DailyRow = {
  orderCount: number;
  settledOrderCount: number;
  promoPendingCount: number;
  costMissingCount: number;
  income: { toString(): string };
  costedIncome: { toString(): string };
  settledIncome: { toString(): string };
  estimatedProfit: { toString(): string };
  actualProfit: { toString(): string };
  combinedProfit: { toString(): string };
  byFeeKind?: unknown;
};
function addRow(t: Totals, r: DailyRow): void {
  t.orderCount += r.orderCount;
  t.settledOrderCount += r.settledOrderCount;
  t.promoPendingCount += r.promoPendingCount;
  t.costMissingCount += r.costMissingCount;
  t.income = t.income.plus(r.income.toString());
  t.costedIncome = t.costedIncome.plus(r.costedIncome.toString());
  t.settledIncome = t.settledIncome.plus(r.settledIncome.toString());
  t.estimated = t.estimated.plus(r.estimatedProfit.toString());
  t.actual = t.actual.plus(r.actualProfit.toString());
  t.combined = t.combined.plus(r.combinedProfit.toString());
  if (r.byFeeKind !== undefined) addFees(t.fees, r.byFeeKind);
}
const totalsOut = (t: Totals) => ({
  orderCount: t.orderCount,
  settledOrderCount: t.settledOrderCount,
  income: m4(t.income),
  settledIncome: m4(t.settledIncome),
  settledIncomeRatio: ratio(t.settledIncome, t.income),
  estimatedProfit: m4(t.estimated),
  actualProfit: m4(t.actual),
  combinedProfit: m4(t.combined),
  // 利润率 = 综合利润 ÷ 计入利润的成交额（成本缺失订单的成交额不计入分母）
  margin: ratio(t.combined, t.costedIncome),
  byFeeKind: feesOut(t.fees),
});

/** 在数据库中按维度求和（006 T061：20 店 × 90 天 × 200 商品约 36 万行，不能全部读进内存） */
const SUM_FIELDS = { orderCount: true, settledOrderCount: true, promoPendingCount: true, costMissingCount: true, income: true, costedIncome: true, settledIncome: true, estimatedProfit: true, actualProfit: true, combinedProfit: true } as const;
type Sums = { [K in keyof typeof SUM_FIELDS]?: { toString(): string } | number | null };
function sumsToRow(s: Sums): DailyRow {
  const n = (v: Sums[keyof Sums]) => (typeof v === 'number' ? v : v === null || v === undefined ? 0 : Number(v.toString()));
  const m = (v: Sums[keyof Sums]) => (v === null || v === undefined ? '0' : v.toString());
  return {
    orderCount: n(s.orderCount),
    settledOrderCount: n(s.settledOrderCount),
    promoPendingCount: n(s.promoPendingCount),
    costMissingCount: n(s.costMissingCount),
    income: m(s.income),
    costedIncome: m(s.costedIncome),
    settledIncome: m(s.settledIncome),
    estimatedProfit: m(s.estimatedProfit),
    actualProfit: m(s.actualProfit),
    combinedProfit: m(s.combinedProfit),
  };
}

const dailyWhere = (scope: TenantScope, runs: readonly RunInfo[], basis: string, from: string, to: string): Prisma.ProfitDailyWhereInput => ({
  tenantId: scope.tenantId,
  dateBasis: basis,
  bizDate: { gte: day(from), lte: day(to) },
  storeId: { in: runs.map((r) => r.storeId) },
  runId: { in: runs.map((r) => r.runId) },
});

/** 各费用项按日求和（byFeeKind 是 JSONB，用 jsonb_each 在数据库中展开；显式带 tenantId） */
async function feesByDate(deps: Pick<Deps, 'db'>, scope: TenantScope, runs: readonly RunInfo[], basis: string, from: string, to: string) {
  return deps.db.$queryRaw<Array<{ bizDate: Date; kind: string; est: Prisma.Decimal | null; act: Prisma.Decimal | null; comb: Prisma.Decimal | null }>>`
    SELECT pd."bizDate", f.key AS kind,
           SUM((f.value->>'estimated')::numeric) AS est, SUM((f.value->>'actual')::numeric) AS act, SUM((f.value->>'combined')::numeric) AS comb
    FROM "ProfitDaily" pd CROSS JOIN LATERAL jsonb_each(pd."byFeeKind") f
    WHERE pd."tenantId" = ${scope.tenantId} AND pd."dateBasis" = ${basis}
      AND pd."bizDate" >= ${day(from)} AND pd."bizDate" <= ${day(to)}
      AND pd."storeId" = ANY(${runs.map((r) => r.storeId)}) AND pd."runId" = ANY(${runs.map((r) => r.runId)})
    GROUP BY pd."bizDate", f.key`;
}

const summaryQuery = z.object({
  storeIds: storeIdsField,
  from: date,
  to: date,
  dateBasis: basisField,
  granularity: z.enum(['day', 'week', 'month']).default('day'),
});

/** GET /api/profit/summary：按日 / 周 / 月的销售额、费用与利润（预估、实际、综合），以及合计 */
export async function summary(deps: Deps, scope: TenantScope, query: z.input<typeof summaryQuery>, opts: QueryOptions = {}) {
  const q = validate(summaryQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const runs = await resolveRuns(deps, scope, q.storeIds, opts.runs);
  const head = { visibleFrom: range.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to };
  if (runs.length === 0) {
    return { ...head, rebuilding: false, series: [], totals: { ...totalsOut(newTotals()), promoPendingOrderCount: 0 }, costCoverage: null, missingCostProducts: [], unmatchedBillTotal: '0.0000', unallocatedPromoTotal: '0.0000' };
  }
  const bizDate = { gte: day(range.from), lte: day(range.to) };
  const [byDate, fees] = await Promise.all([
    deps.db.profitDaily.groupBy({ by: ['bizDate'], where: dailyWhere(scope, runs, q.dateBasis, range.from, range.to), _sum: SUM_FIELDS }),
    feesByDate(deps, scope, runs, q.dateBasis, range.from, range.to),
  ]);

  const buckets = new Map<string, Totals>();
  const all = newTotals();
  for (const r of byDate) {
    const b = bucketOf(ymd(r.bizDate), q.granularity);
    const cur = buckets.get(b) ?? newTotals();
    const row = sumsToRow(r._sum);
    addRow(cur, row);
    buckets.set(b, cur);
    addRow(all, row);
  }
  for (const f of fees) {
    const fee = { [f.kind]: { estimated: (f.est ?? 0).toString(), actual: (f.act ?? 0).toString(), combined: (f.comb ?? 0).toString() } };
    const b = bucketOf(ymd(f.bizDate), q.granularity);
    const cur = buckets.get(b) ?? newTotals();
    addFees(cur.fees, fee);
    buckets.set(b, cur);
    addFees(all.fees, fee);
  }

  const storeIds = runs.map((r) => r.storeId);
  const [unmatched, unallocated, missing] = await Promise.all([
    deps.db.unmatchedBillFlow.aggregate({ where: { tenantId: scope.tenantId, storeId: { in: storeIds }, bizDate }, _sum: { amount: true } }),
    deps.db.unallocatedPromo.aggregate({ where: { tenantId: scope.tenantId, storeId: { in: storeIds }, bizDate }, _sum: { amount: true } }),
    missingCostSkusForRuns(deps, scope, runs, range.from, range.to),
  ]);
  return {
    ...head,
    rebuilding: runs.some((r) => r.rebuilding),
    series: [...buckets.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([bucket, v]) => ({ bucket, ...totalsOut(v) })),
    totals: { ...totalsOut(all), promoPendingOrderCount: all.promoPendingCount },
    costCoverage: ratio(all.costedIncome, all.income),
    missingCostProducts: missing.map((m) => ({ storeId: m.storeId, productId: m.productId, productName: m.productName, skuId: m.skuId, merchantCode: m.merchantCode, orderCount: m.orderCount, income: m.income })),
    unmatchedBillTotal: m4(dec(unmatched._sum.amount) ?? D(0)),
    unallocatedPromoTotal: m4(dec(unallocated._sum.amount) ?? D(0)),
  };
}

/** 商品名称与商家编码（来自 004 的 SKU 目录）：按 (storeId, productId) 汇总 */
async function productCatalog(deps: Pick<Deps, 'db'>, scope: TenantScope, storeIds: readonly string[]) {
  const rows = await deps.db.skuCatalog.findMany({
    where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] } },
    select: { storeId: true, productId: true, skuId: true, productName: true, skuSpec: true, merchantCode: true },
    orderBy: { lastSeenAt: 'desc' },
  });
  const products = new Map<string, { name: string | null; codes: Set<string> }>();
  for (const r of rows) {
    const k = `${r.storeId}|${r.productId}`;
    const p = products.get(k) ?? { name: null, codes: new Set<string>() };
    p.name ??= r.productName;
    if (r.merchantCode) p.codes.add(r.merchantCode);
    products.set(k, p);
  }
  return { products, skus: new Map(rows.map((r) => [`${r.storeId}|${r.skuId}`, r])) };
}

const productsQuery = z.object({
  storeIds: storeIdsField,
  from: date,
  to: date,
  dateBasis: basisField,
  q: z.string().trim().max(100).optional(),
  costMissingOnly: z.boolean().optional(),
  sort: z.enum(['combinedProfit', 'profit', 'margin', 'income']).default('combinedProfit'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * GET /api/profit/products：按「店铺 + 商品」分行（多店时不跨店合并，006 research R9）。
 * 全部订单都缺成本的商品（costMissing = true）不参与排序，放在 costMissingItems 单独一组（006 US4 场景 4）。
 */
export async function products(deps: Deps, scope: TenantScope, query: z.input<typeof productsQuery>, opts: QueryOptions = {}, paging: 'page' | 'all' = 'page') {
  const q = validate(productsQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const runs = await resolveRuns(deps, scope, q.storeIds, opts.runs);
  const head = { visibleFrom: range.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to, rebuilding: runs.some((r) => r.rebuilding) };
  if (runs.length === 0) return { ...head, total: 0, summary: { productCount: 0, lossCount: 0, lossProfit: '0.0000', lossIncome: '0.0000', lossMargin: null }, items: [], costMissingItems: [] };
  const rows = await deps.db.profitDaily.groupBy({
    by: ['storeId', 'productId'],
    where: { ...dailyWhere(scope, runs, q.dateBasis, range.from, range.to), productId: { not: null } },
    _sum: SUM_FIELDS,
  });
  const acc = new Map<string, Totals & { storeId: string; productId: string }>();
  for (const r of rows) {
    const k = `${r.storeId}|${r.productId as string}`;
    const a = acc.get(k) ?? { ...newTotals(), storeId: r.storeId, productId: r.productId as string };
    addRow(a, sumsToRow(r._sum));
    acc.set(k, a);
  }
  const catalog = await productCatalog(deps, scope, runs.map((r) => r.storeId));
  const needle = q.q?.toLowerCase();
  const all = [...acc.values()]
    .map((a) => {
      const c = catalog.products.get(`${a.storeId}|${a.productId}`);
      return { a, name: c?.name ?? null, codes: c ? [...c.codes] : [], margin: a.costedIncome.isZero() ? null : a.combined.div(a.costedIncome), costMissing: a.orderCount > 0 && a.costMissingCount === a.orderCount };
    })
    .filter((x) => !needle || x.a.productId.toLowerCase().includes(needle) || (x.name ?? '').toLowerCase().includes(needle) || x.codes.some((c) => c.toLowerCase().includes(needle)));

  const out = (x: (typeof all)[number]) => ({
    storeId: x.a.storeId,
    productId: x.a.productId,
    productName: x.name,
    orderCount: x.a.orderCount,
    costMissingCount: x.a.costMissingCount,
    income: m4(x.a.income),
    estimatedProfit: m4(x.a.estimated),
    actualProfit: m4(x.a.actual),
    combinedProfit: m4(x.a.combined),
    margin: x.margin?.toFixed(8) ?? null,
    isLoss: isLoss(x.a.combined),
    costMissing: x.costMissing,
  });
  const byKey = (x: (typeof all)[number]): Dec | null => (q.sort === 'margin' ? x.margin : q.sort === 'income' ? x.a.income : x.a.combined);
  const cmp = (x: (typeof all)[number], y: (typeof all)[number]) => {
    const kx = byKey(x);
    const ky = byKey(y);
    // 利润率为空（没有计入利润的成交额）的排在最后
    if (kx === null || ky === null) return kx === ky ? 0 : kx === null ? 1 : -1;
    return q.order === 'desc' ? ky.comparedTo(kx) : kx.comparedTo(ky);
  };
  const tie = (x: (typeof all)[number], y: (typeof all)[number]) => (`${x.a.storeId}|${x.a.productId}` < `${y.a.storeId}|${y.a.productId}` ? -1 : 1);

  const ranked = all.filter((x) => (q.costMissingOnly ? x.costMissing : !x.costMissing)).sort((x, y) => cmp(x, y) || tie(x, y));
  const missingGroup = q.costMissingOnly ? [] : all.filter((x) => x.costMissing).sort((x, y) => y.a.income.comparedTo(x.a.income) || tie(x, y));
  // 跨页汇总（与排行同一范围：按搜索条件过滤、不含全部缺成本的商品）
  // lossMargin 与行内利润率同一口径：分母为计入利润的成交额
  const losses = ranked.filter((x) => isLoss(x.a.combined));
  const lossProfit = losses.reduce((acc, x) => acc.plus(x.a.combined), D(0));
  const lossCosted = losses.reduce((acc, x) => acc.plus(x.a.costedIncome), D(0));
  const summary = {
    productCount: ranked.length,
    lossCount: losses.length,
    lossProfit: m4(lossProfit),
    lossIncome: m4(losses.reduce((acc, x) => acc.plus(x.a.income), D(0))),
    lossMargin: lossCosted.isZero() ? null : lossProfit.div(lossCosted).toFixed(8),
  };
  return {
    ...head,
    total: ranked.length,
    summary,
    // 'all'：一次取出全部（漏斗、导出用，避免逐页重复聚合）
    items: (paging === 'all' ? ranked : ranked.slice((q.page - 1) * q.pageSize, q.page * q.pageSize)).map(out),
    costMissingItems: missingGroup.map(out),
  };
}

const skusQuery = z.object({ storeId: z.string().min(1), productId: z.string().min(1).max(64), from: date, to: date, dateBasis: basisField });

/** GET /api/profit/products/:productId/skus：按 SKU 汇总（与 ProfitDaily 同口径：成本缺失订单只计成交额和单数） */
export async function productSkus(deps: Deps, scope: TenantScope, query: z.input<typeof skusQuery>, opts: QueryOptions = {}) {
  const q = validate(skusQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const [run] = await resolveRuns(deps, scope, [q.storeId], opts.runs);
  const head = { visibleFrom: range.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to, rebuilding: run?.rebuilding ?? false };
  if (!run) return { ...head, productName: null, items: [] };
  const inRange = { gte: day(range.from), lte: day(range.to) };
  const list = await deps.db.orderProfit.findMany({
    where: { tenantId: scope.tenantId, runId: run.runId, storeId: run.storeId, productId: q.productId, ...(q.dateBasis === 'ORDER_DATE' ? { orderBizDate: inRange } : { settlementBizDate: inRange }) },
    select: { skuId: true, merchantCode: true, income: true, estimatedProfit: true, actualProfit: true, costMissing: true },
  });
  const acc = new Map<string, Totals & { merchantCode: string | null }>();
  for (const o of list) {
    const a = acc.get(o.skuId) ?? { ...newTotals(), merchantCode: o.merchantCode };
    const income = D(o.income.toString());
    a.orderCount++;
    a.income = a.income.plus(income);
    if (o.costMissing) a.costMissingCount++;
    else {
      const est = D(o.estimatedProfit.toString());
      const act = dec(o.actualProfit);
      a.costedIncome = a.costedIncome.plus(income);
      a.estimated = a.estimated.plus(est);
      if (act) a.actual = a.actual.plus(act);
      a.combined = a.combined.plus(act ?? est);
    }
    acc.set(o.skuId, a);
  }
  const catalog = await productCatalog(deps, scope, [run.storeId]);
  return {
    ...head,
    productName: catalog.products.get(`${run.storeId}|${q.productId}`)?.name ?? null,
    items: [...acc.entries()]
      .sort(([, x], [, y]) => y.income.comparedTo(x.income))
      .map(([skuId, a]) => ({
        skuId,
        skuSpec: catalog.skus.get(`${run.storeId}|${skuId}`)?.skuSpec ?? null,
        merchantCode: a.merchantCode,
        orderCount: a.orderCount,
        costMissingCount: a.costMissingCount,
        income: m4(a.income),
        estimatedProfit: m4(a.estimated),
        actualProfit: m4(a.actual),
        combinedProfit: m4(a.combined),
        margin: ratio(a.combined, a.costedIncome),
        isLoss: isLoss(a.combined),
      })),
  };
}

/**
 * 费用项名称按店铺的「平台 + 店铺类型」显示（009 FR-027）；店铺查不到时用通用名称。
 * 同时返回店铺的平台显示名（拼多多 / 淘宝 / 天猫）。
 */
async function storeLabels(deps: Pick<Deps, 'db'>, scope: TenantScope, storeId: string): Promise<{ platformLabel: string; feeLabel: (feeKind: string) => string }> {
  const s = await deps.db.store.findFirst({ where: { tenantId: scope.tenantId, id: storeId }, select: { platform: true, shopType: true } });
  if (!s) return { platformLabel: '', feeLabel: commonFeeLabel };
  const d = platformOf(s.platform);
  return { platformLabel: displayLabel(s.platform, s.shopType), feeLabel: (k) => d.feeLabel(k, s.shopType) };
}

const ordersQuery = z.object({
  storeId: z.string().min(1),
  from: date,
  to: date,
  productId: z.string().min(1).max(64).optional(),
  skuId: z.string().min(1).max(64).optional(),
  status: z.enum(['ESTIMATED', 'PENDING_SETTLEMENT', 'ACTUAL', 'REVERSED']).optional(),
  costMissing: z.boolean().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET /api/profit/orders：订单利润列表，每条带费用项（source、params），供追溯（FR-008） */
export async function orders(deps: Deps, scope: TenantScope, query: z.input<typeof ordersQuery>, opts: QueryOptions = {}) {
  const q = validate(ordersQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const [run] = await resolveRuns(deps, scope, [q.storeId], opts.runs);
  const head = { visibleFrom: range.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to, rebuilding: run?.rebuilding ?? false };
  if (!run) return { ...head, total: 0, items: [] };
  const labels = await storeLabels(deps, scope, run.storeId);
  const where: Prisma.OrderProfitWhereInput = {
    tenantId: scope.tenantId,
    runId: run.runId,
    storeId: run.storeId,
    orderBizDate: { gte: day(range.from), lte: day(range.to) },
    ...(q.productId ? { productId: q.productId } : {}),
    ...(q.skuId ? { skuId: q.skuId } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.costMissing !== undefined ? { costMissing: q.costMissing } : {}),
  };
  const [total, list] = await Promise.all([
    deps.db.orderProfit.count({ where }),
    deps.db.orderProfit.findMany({ where, include: { components: true }, orderBy: [{ orderBizDate: 'desc' }, { orderNo: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
  ]);
  return {
    ...head,
    total,
    items: list.map((o) => ({
      orderId: o.orderId,
      orderNo: o.orderNo,
      lineNo: o.lineNo,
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
        .map((c) => ({ feeKind: c.feeKind, feeLabel: labels.feeLabel(c.feeKind), basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params }))
        .sort((a, b) => (`${a.basis}|${a.feeKind}` < `${b.basis}|${b.feeKind}` ? -1 : 1)),
    })),
  };
}

const orderTraceQuery = z.object({ storeId: z.string().min(1), orderNo: z.string().min(1).max(64) });

/**
 * GET /api/profit/orders/:orderNo/events：一张订单的利润追溯——成交收入、每项费用（来源与参数）和状态变化历史（FR-008、FR-018）。
 * 按 (storeId, 平台订单号) 查询；店铺不属于本租户或订单不存在一律 404。
 * 009：一笔订单可能有多行（子订单），`lines[]` 按子订单号列出每一行；顶层的 order、profit、events 为第一行（拼多多只有一行）。
 */
export async function orderTrace(deps: Deps, scope: TenantScope, query: z.input<typeof orderTraceQuery>, opts: QueryOptions = {}) {
  const q = validate(orderTraceQuery, query);
  const [run] = await resolveRuns(deps, scope, [q.storeId], opts.runs);
  const orders = await deps.db.order.findMany({
    where: { tenantId: scope.tenantId, storeId: q.storeId, orderNo: q.orderNo },
    orderBy: { lineNo: 'asc' },
    select: { id: true, bizDate: true, orderNo: true, lineNo: true, productId: true, productName: true, skuId: true, skuSpec: true, merchantCode: true },
  });
  const [head] = orders;
  if (!head) throw notFoundError('订单');
  // 超出套餐可查看范围的订单按不存在处理（001 FR-023、006 SC-006），否则免费版可以逐笔查到 7 天以前的利润明细
  const visible = opts.visible ?? (await deps.visible.get(scope));
  if (visible.visibleFrom !== null && head.bizDate < day(visible.visibleFrom)) throw notFoundError('订单');
  // 各行的利润和状态变化历史一次查出（多行订单不逐行查询）
  const ids = orders.map((o) => o.id);
  const [labels, profits, events] = await Promise.all([
    storeLabels(deps, scope, q.storeId),
    run ? deps.db.orderProfit.findMany({ where: { tenantId: scope.tenantId, runId: run.runId, storeId: q.storeId, orderId: { in: ids } }, include: { components: true } }) : Promise.resolve([]),
    deps.db.orderProfitEvent.findMany({ where: { tenantId: scope.tenantId, orderId: { in: ids } }, orderBy: { at: 'asc' } }),
  ]);
  const line = (o: (typeof orders)[number]) =>
    traceLine(
      o,
      profits.find((p) => p.orderId === o.id) ?? null,
      events.filter((e) => e.orderId === o.id),
      labels.feeLabel,
    );
  const first = line(head);
  const lines = [first, ...orders.slice(1).map(line)];
  return { rebuilding: run?.rebuilding ?? false, platformLabel: labels.platformLabel, order: first.order, profit: first.profit, events: first.events, lines };
}

type TraceProfit = Prisma.OrderProfitGetPayload<{ include: { components: true } }>;
type TraceEvent = Prisma.OrderProfitEventGetPayload<object>;

/** 订单追溯的一行：订单信息、这一行的利润明细和状态变化历史 */
function traceLine(
  order: { id: string; bizDate: Date; orderNo: string; lineNo: string; productId: string; productName: string | null; skuId: string; skuSpec: string | null; merchantCode: string | null },
  profit: TraceProfit | null,
  events: readonly TraceEvent[],
  feeLabel: (feeKind: string) => string,
) {
  const items = events.map(eventView);
  const { id: _id, bizDate: _bizDate, lineNo, ...info } = order;
  return {
    lineNo,
    order: info,
    profit: profit && {
      status: profit.status,
      orderBizDate: ymd(profit.orderBizDate),
      settlementBizDate: profit.settlementBizDate ? ymd(profit.settlementBizDate) : null,
      costMissing: profit.costMissing,
      promoPending: profit.promoPending,
      income: m4(D(profit.income.toString())),
      estimatedProfit: m4(D(profit.estimatedProfit.toString())),
      actualProfit: profit.actualProfit?.toFixed(4) ?? null,
      components: profit.components
        .map((c) => ({ feeKind: c.feeKind, feeLabel: feeLabel(c.feeKind), basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params }))
        .sort((a, b) => (`${a.basis}|${a.feeKind}` < `${b.basis}|${b.feeKind}` ? -1 : 1)),
    },
    events: items,
  };
}

/** 按内部订单 ID 读取状态与利润变化历史（FR-018） */
export async function orderEvents(deps: Pick<Deps, 'db'>, scope: TenantScope, orderId: string) {
  const order = await deps.db.order.findFirst({ where: { tenantId: scope.tenantId, id: orderId }, select: { id: true } });
  if (!order) throw notFoundError('订单');
  const events = await deps.db.orderProfitEvent.findMany({ where: { tenantId: scope.tenantId, orderId }, orderBy: { at: 'asc' } });
  return { items: events.map(eventView) };
}

const eventView = (e: TraceEvent) => ({ fromStatus: e.fromStatus, toStatus: e.toStatus, reason: e.reason, before: e.before, after: e.after, at: e.at.toISOString() });

const varianceQuery = z.object({ storeId: z.string().min(1), from: date, to: date, limit: z.coerce.number().int().min(1).max(200).default(20) });

/** GET /api/profit/variance：预估与实际差异最大的订单，以及按费用项汇总的差异（FR-019） */
export async function variance(deps: Deps, scope: TenantScope, query: z.input<typeof varianceQuery>, opts: QueryOptions = {}) {
  const q = validate(varianceQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const [run] = await resolveRuns(deps, scope, [q.storeId], opts.runs);
  const head = { visibleFrom: range.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to };
  if (!run) return { ...head, orders: [], byFeeKind: {} };
  const list = await deps.db.orderProfit.findMany({
    where: { tenantId: scope.tenantId, runId: run.runId, storeId: run.storeId, orderBizDate: { gte: day(range.from), lte: day(range.to) }, actualProfit: { not: null }, costMissing: false },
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
    ...head,
    orders: rows.slice(0, q.limit).map((r) => ({ ...r, estimatedProfit: m4(r.estimatedProfit), actualProfit: m4(r.actualProfit), diff: m4(r.diff) })),
    byFeeKind: Object.fromEntries(
      Object.entries(byKind)
        .map(([k, v]) => [k, { estimated: m4(v.estimated), actual: m4(v.actual), diff: m4(v.actual.minus(v.estimated)) }] as const)
        .sort(([, a], [, b]) => D(b.diff).abs().comparedTo(D(a.diff).abs())),
    ),
  };
}

const WINDOWS = [1, 7, 14, 30] as const;
const windowField = z.coerce.number().pipe(z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30)])).default(7);
const breakevenQuery = z.object({ storeIds: storeIdsField, window: windowField });

/** 统计期不能超过套餐可查看的天数（免费版 7 天时只能选 1、7 天） */
async function assertWindow(deps: Pick<Deps, 'visible'>, scope: TenantScope, window: number, opts: QueryOptions): Promise<VisibleRange> {
  const v = opts.visible ?? (await deps.visible.get(scope));
  if (v.visibleDays !== null && window > v.visibleDays) {
    throw new HttpError(400, 'VALIDATION', `当前套餐可查看最近 ${v.visibleDays} 天，统计期不能超过 ${v.visibleDays} 天`, { allowedWindows: WINDOWS.filter((w) => w <= (v.visibleDays as number)) });
  }
  return v;
}

/** GET /api/profit/breakeven：商品保本 ROI 与推广计划盈亏（统计期截止到昨天） */
export async function breakeven(deps: Deps, scope: TenantScope, query: z.input<typeof breakevenQuery>, opts: QueryOptions = {}) {
  const q = validate(breakevenQuery, query);
  const v = await assertWindow(deps, scope, q.window, opts);
  const runs = await resolveRuns(deps, scope, q.storeIds, opts.runs);
  if (runs.length === 0) return { visibleFrom: v.visibleFrom, rebuilding: false, asOfDate: null, products: [], plans: [] };
  const where = { tenantId: scope.tenantId, windowDays: q.window, OR: runs.map((r) => ({ storeId: r.storeId, runId: r.runId })) };
  const [prods, plans, catalog] = await Promise.all([
    deps.db.productBreakeven.findMany({ where, orderBy: [{ storeId: 'asc' }, { productId: 'asc' }] }),
    deps.db.planProfitability.findMany({ where, orderBy: [{ storeId: 'asc' }, { planId: 'asc' }] }),
    productCatalog(deps, scope, runs.map((r) => r.storeId)),
  ]);
  const s = (x: { toString(): string } | null) => (x === null ? null : x.toString());
  return {
    visibleFrom: v.visibleFrom,
    rebuilding: runs.some((r) => r.rebuilding),
    asOfDate: prods[0] ? ymd(prods[0].asOfDate) : plans[0] ? ymd(plans[0].asOfDate) : null,
    products: prods.map((p) => ({
      storeId: p.storeId,
      productId: p.productId,
      productName: catalog.products.get(`${p.storeId}|${p.productId}`)?.name ?? null,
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

const storesOverviewQuery = z.object({ storeIds: storeIdsField, from: date, to: date, dateBasis: basisField, window: windowField });

/** 多店汇总（006 US5、research R9）：每店一行，金额求和；利润率在服务层用合计重新相除；亏钱计划数取统计期 window 的计划 */
export async function storesOverview(deps: Deps, scope: TenantScope, query: z.input<typeof storesOverviewQuery>, opts: QueryOptions = {}) {
  const q = validate(storesOverviewQuery, query);
  const range = await clampRange(deps, scope, q.from, q.to, opts);
  const v = await assertWindow(deps, scope, q.window, { ...opts, visible: opts.visible ?? { visibleFrom: range.visibleFrom, visibleDays: range.visibleDays } });
  const runs = await resolveRuns(deps, scope, q.storeIds, opts.runs);
  const head = { visibleFrom: v.visibleFrom, clampedFrom: range.clampedFrom, from: range.from, to: range.to, rebuilding: runs.some((r) => r.rebuilding) };
  if (runs.length === 0) return { ...head, rows: [], totals: { ...totalsOut(newTotals()), lossPlanCount: 0 } };
  const [rows, loss] = await Promise.all([
    deps.db.profitDaily.groupBy({ by: ['storeId'], where: dailyWhere(scope, runs, q.dateBasis, range.from, range.to), _sum: SUM_FIELDS }),
    deps.db.planProfitability.groupBy({
      by: ['storeId'],
      where: { tenantId: scope.tenantId, windowDays: q.window, verdict: { in: ['LOSS', 'SPEND_NO_SALES'] }, OR: runs.map((r) => ({ storeId: r.storeId, runId: r.runId })) },
      _count: { _all: true },
    }),
  ]);
  const per = new Map(runs.map((r) => [r.storeId, newTotals()]));
  const all = newTotals();
  for (const r of rows) {
    const row = sumsToRow(r._sum);
    const t = per.get(r.storeId);
    if (t) addRow(t, row);
    addRow(all, row);
  }
  const lossCount = new Map(loss.map((l) => [l.storeId, l._count._all]));
  return {
    ...head,
    rows: runs.map((r) => {
      const { byFeeKind: _f, ...t } = totalsOut(per.get(r.storeId) ?? newTotals());
      return { storeId: r.storeId, rebuilding: r.rebuilding, ...t, lossPlanCount: lossCount.get(r.storeId) ?? 0 };
    }),
    totals: { ...totalsOut(all), lossPlanCount: [...lossCount.values()].reduce((a, b) => a + b, 0) },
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

async function missingCostSkusForRuns(deps: Pick<Deps, 'db'>, scope: TenantScope, runs: readonly RunInfo[], from?: string, to?: string): Promise<MissingCostSkuRow[]> {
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

/** 缺成本的 SKU（004 US3 的数据来源，research R7）：按成交额从高到低；不按套餐截取（这是待补录清单，不是经营数据展示） */
export async function missingCostSkus(deps: Pick<Deps, 'db' | 'stores'>, scope: TenantScope, storeId: string, from?: string, to?: string): Promise<MissingCostSkuRow[]> {
  return missingCostSkusForRuns(deps, scope, await resolveRuns(deps, scope, [storeId]), from, to);
}
