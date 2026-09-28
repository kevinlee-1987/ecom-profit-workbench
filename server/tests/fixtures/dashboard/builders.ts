import { randomUUID } from 'node:crypto';
import { resolveSessionUser, type UserContext } from '../../../src/auth/session-resolver.js';
import type { DashboardDeps } from '../../../src/dashboard/access.js';
import type { Prisma } from '../../../src/generated/prisma/client.js';
import { bindStore } from '../../../src/tenancy/store.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { PlanVisibleRangeProvider } from '../../../src/tenancy/visible-from.js';
import { login, makeAuthEnv, randomPhone, type AuthEnv } from '../../integration/auth/helpers.js';

/**
 * 006 看板测试数据（T012）：真实的租户、店铺（001），直接写入 005 / 003 的结果表（金额一律用字符串）。
 * 看板只读这些表，所以不经过利润引擎。
 */
export interface DashEnv {
  auth: AuthEnv;
  deps: DashboardDeps;
  who: UserContext;
  token: string;
  tenantId: string;
  stores: string[];
  runs: Record<string, string>;
}

export async function makeDashEnv(storeCount = 1, opts: { plan?: string } = {}): Promise<DashEnv> {
  const auth = await makeAuthEnv();
  const { db, redis } = auth.deps;
  const r = await login(auth, randomPhone());
  const tenantId = r.activeTenantId ?? '';
  if (opts.plan) await db.tenantPlan.create({ data: { tenantId, planCode: opts.plan, effectiveFrom: new Date('2020-01-01T00:00:00Z'), reason: 'test' } });
  const who = await resolveSessionUser(db, r.token);
  const stores: string[] = [];
  const runs: Record<string, string> = {};
  for (let i = 0; i < storeCount; i++) {
    // 绑定每小时限 10 次（001 FR-016），测试里一次建很多店时清掉计数
    await redis.del(`rate:store-bind:${who.userId}:${Math.floor(Date.now() / 3_600_000)}`);
    const { storeId } = await bindStore({ db, redis }, { ...who, role: 'OWNER' }, { platform: 'PDD', platformStoreId: `PDD-${randomUUID().slice(0, 8)}`, storeName: `店铺${i + 1}` });
    const runId = `run-${randomUUID().slice(0, 8)}`;
    await db.storeProfitState.create({ data: { tenantId, storeId, activeRunId: runId } });
    stores.push(storeId);
    runs[storeId] = runId;
  }
  const deps: DashboardDeps = { db, stores: new DbStoreBindingLookup(db), visible: new PlanVisibleRangeProvider(db) };
  return { auth, deps, who, token: r.token, tenantId, stores, runs };
}

const money = (v: string | undefined, d = '0') => v ?? d;

export interface DailySeed {
  storeId: string;
  date: string;
  productId?: string | null;
  basis?: 'ORDER_DATE' | 'SETTLEMENT_DATE';
  orderCount?: number;
  costMissingCount?: number;
  income?: string;
  costedIncome?: string;
  estimatedProfit?: string;
  actualProfit?: string;
  combinedProfit?: string;
  settledOrderCount?: number;
  settledIncome?: string;
  promoPendingCount?: number;
  byFeeKind?: Record<string, { estimated: string; actual: string; combined: string }>;
}

export async function seedDaily(env: DashEnv, rows: DailySeed[]): Promise<void> {
  await env.deps.db.profitDaily.createMany({
    data: rows.map((r) => ({
      tenantId: env.tenantId,
      storeId: r.storeId,
      runId: env.runs[r.storeId] as string,
      productId: r.productId === undefined ? 'P1' : r.productId,
      bizDate: new Date(`${r.date}T00:00:00Z`),
      dateBasis: r.basis ?? 'ORDER_DATE',
      orderCount: r.orderCount ?? 1,
      costMissingCount: r.costMissingCount ?? 0,
      income: money(r.income, '100'),
      costedIncome: money(r.costedIncome, r.income ?? '100'),
      estimatedProfit: money(r.estimatedProfit),
      actualProfit: money(r.actualProfit),
      combinedProfit: money(r.combinedProfit, r.estimatedProfit ?? '0'),
      settledOrderCount: r.settledOrderCount ?? 0,
      settledIncome: money(r.settledIncome),
      promoPendingCount: r.promoPendingCount ?? 0,
      costCoverage: null,
      byFeeKind: (r.byFeeKind ?? {}) as Prisma.InputJsonValue,
    })),
  });
}

export interface PlanSeed {
  storeId: string;
  planId: string;
  planName?: string;
  window?: number;
  spend: string;
  gmv: string;
  actualRoi?: string | null;
  breakevenRoi?: string | null;
  verdict: string;
  estimatedLoss?: string | null;
  lossPer100?: string | null;
  suggestedMinRoi?: string | null;
  lossWithoutPromo?: boolean;
  productDetail?: unknown[];
}

export async function seedPlans(env: DashEnv, rows: PlanSeed[], asOf = '2026-09-26'): Promise<void> {
  await env.deps.db.planProfitability.createMany({
    data: rows.map((p) => ({
      tenantId: env.tenantId,
      storeId: p.storeId,
      runId: env.runs[p.storeId] as string,
      planId: p.planId,
      planName: p.planName ?? `计划${p.planId}`,
      planType: 'SEARCH',
      windowDays: p.window ?? 7,
      asOfDate: new Date(`${asOf}T00:00:00Z`),
      spend: p.spend,
      gmv: p.gmv,
      actualRoi: p.actualRoi ?? null,
      breakevenRoi: p.breakevenRoi ?? null,
      verdict: p.verdict,
      estimatedLoss: p.estimatedLoss ?? null,
      lossPer100: p.lossPer100 ?? null,
      suggestedMinRoi: p.suggestedMinRoi ?? null,
      lossWithoutPromo: p.lossWithoutPromo ?? false,
      productDetail: (p.productDetail ?? []) as Prisma.InputJsonValue,
    })),
  });
}

export async function seedProductBreakeven(env: DashEnv, rows: Array<{ storeId: string; productId: string; window?: number; breakevenRoi?: string | null; flag?: string; effectiveWindowDays?: number }>, asOf = '2026-09-26'): Promise<void> {
  await env.deps.db.productBreakeven.createMany({
    data: rows.map((p) => ({
      tenantId: env.tenantId,
      storeId: p.storeId,
      runId: env.runs[p.storeId] as string,
      productId: p.productId,
      windowDays: p.window ?? 7,
      asOfDate: new Date(`${asOf}T00:00:00Z`),
      income: '1000',
      prePromoProfit: '250',
      prePromoMargin: '0.25',
      breakevenRoi: p.breakevenRoi === undefined ? '4' : p.breakevenRoi,
      flag: p.flag ?? 'OK',
      effectiveWindowDays: p.effectiveWindowDays ?? p.window ?? 7,
      skuDetail: [],
    })),
  });
}

export async function seedSync(env: DashEnv, storeId: string, rows: Array<{ kind: 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT'; lastSuccessAt: Date | null; lastFailure?: Record<string, string> }>): Promise<void> {
  await env.deps.db.syncStatus.createMany({
    data: rows.map((r) => ({
      tenantId: env.tenantId,
      storeId,
      kind: r.kind,
      lastSuccessAt: r.lastSuccessAt,
      lastBatchId: 'b',
      lastResult: r.lastSuccessAt ? 'SUCCEEDED' : 'FAILED',
      ...(r.lastFailure ? { lastFailure: r.lastFailure } : {}),
    })),
  });
}

export async function seedCatalog(env: DashEnv, storeId: string, productId: string, productName: string, merchantCode: string | null = null): Promise<void> {
  await env.deps.db.skuCatalog.create({ data: { tenantId: env.tenantId, storeId, productId, skuId: `${productId}-K`, merchantCode, productName, firstSeenAt: new Date(), lastSeenAt: new Date() } });
}

export async function seedSellerFee(env: DashEnv, storeId: string): Promise<void> {
  await env.deps.db.sellerFeeConfig.create({
    data: { tenantId: env.tenantId, storeId, waybillPerOrder: '2', packagingPerUnit: '1', returnRecoveryRatio: '1', effectiveFrom: new Date('1970-01-01T00:00:00Z'), createdBy: 't' },
  });
}

export interface OrderTraceSeed {
  storeId: string;
  /** 009：默认拼多多 */
  platform?: string;
  orderNo: string;
  /** 009：子订单号，默认空字符串 */
  lineNo?: string;
  date: string;
  productId: string;
  productName: string;
  skuId: string;
  skuSpec: string;
  merchantCode?: string | null;
  income: string;
  status: 'ESTIMATED' | 'PENDING_SETTLEMENT' | 'ACTUAL';
  costMissing?: boolean;
  settlementDate?: string;
  /** 费用项：金额为负数表示支出 */
  components: Array<{ feeKind: string; basis: 'ESTIMATED' | 'ACTUAL'; amount: string; source: string; params?: Record<string, string> }>;
}

/** 订单与订单利润（006 T012）：Order、OrderProfit（写入当前 run）、费用项和状态变化事件 */
export async function seedOrderTrace(env: DashEnv, rows: OrderTraceSeed[]): Promise<void> {
  const { db } = env.deps;
  const day = (d: string) => new Date(`${d}T00:00:00Z`);
  const sumOf = (r: OrderTraceSeed, basis: 'ESTIMATED' | 'ACTUAL') => r.components.filter((c) => c.basis === basis).reduce((a, c) => a + Number(c.amount), 0).toFixed(4);
  for (const r of rows) {
    const order = await db.order.create({
      data: {
        tenantId: env.tenantId, storeId: r.storeId, platform: r.platform ?? 'PDD', orderNo: r.orderNo, lineNo: r.lineNo ?? '', orderedAt: new Date(`${r.date}T04:00:00Z`), paidAt: new Date(`${r.date}T04:00:00Z`),
        productId: r.productId, productName: r.productName, skuId: r.skuId, skuSpec: r.skuSpec, merchantCode: r.merchantCode ?? null, quantity: 1, sellerIncome: r.income,
        province: '浙江省', rawStatus: r.status === 'ACTUAL' ? '已签收' : '已发货', bizDate: day(r.date), sourceBatchId: 'seed', sourceExportedAt: new Date(), ruleVersion: 'seed',
      },
    });
    const estimated = sumOf(r, 'ESTIMATED');
    const actual = r.status === 'ACTUAL' ? sumOf(r, 'ACTUAL') : null;
    const profit = await db.orderProfit.create({
      data: {
        tenantId: env.tenantId, storeId: r.storeId, runId: env.runs[r.storeId] as string, orderId: order.id, orderNo: r.orderNo, lineNo: r.lineNo ?? '', productId: r.productId, skuId: r.skuId, merchantCode: r.merchantCode ?? null,
        status: r.status, costMissing: r.costMissing ?? false, promoPending: false, orderBizDate: day(r.date), settlementBizDate: r.settlementDate ? day(r.settlementDate) : null,
        income: r.income, estimatedProfit: estimated, actualProfit: actual, prePromoProfit: estimated, lastJobId: 'seed',
      },
    });
    await db.orderProfitComponent.createMany({
      data: r.components.map((c) => ({ tenantId: env.tenantId, orderProfitId: profit.id, feeKind: c.feeKind, basis: c.basis, amount: c.amount, source: c.source, params: (c.params ?? {}) as Prisma.InputJsonValue })),
    });
    const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
    const steps: Array<{ from: 'ESTIMATED' | 'PENDING_SETTLEMENT' | null; to: 'ESTIMATED' | 'PENDING_SETTLEMENT' | 'ACTUAL'; reason: string; at: Date }> = [{ from: null, to: 'ESTIMATED', reason: 'created', at: at(r.date, 5) }];
    if (r.status !== 'ESTIMATED') steps.push({ from: 'ESTIMATED', to: 'PENDING_SETTLEMENT', reason: 'recalc', at: at(r.date, 9) });
    if (r.status === 'ACTUAL') steps.push({ from: 'PENDING_SETTLEMENT', to: 'ACTUAL', reason: 'reconcile', at: at(r.settlementDate ?? r.date, 10) });
    await db.orderProfitEvent.createMany({
      data: steps.map((s) => ({ tenantId: env.tenantId, storeId: r.storeId, orderId: order.id, runId: env.runs[r.storeId] as string, fromStatus: s.from, toStatus: s.to, reason: s.reason, after: { status: s.to }, triggeredBy: 'seed', at: s.at })),
    });
  }
}
