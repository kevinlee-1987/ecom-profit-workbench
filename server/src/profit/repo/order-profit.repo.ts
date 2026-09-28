import { randomUUID } from 'node:crypto';
import type { OrderProfit, OrderProfitComponent, Prisma } from '../../generated/prisma/client.js';
import type { Db, Tx } from '../../shared/db.js';
import { isUniqueViolation } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { OrderProfitResult } from '../core/types.js';

type DbLike = Db | Tx;
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

// ——— run 与店铺状态（data-model C1、C2，research R6） ———

export interface RunState {
  activeRunId: string;
  rebuildingRunId: string | null;
}

export async function getRunState(db: DbLike, scope: TenantScope, storeId: string): Promise<RunState | null> {
  const s = await db.storeProfitState.findFirst({ where: { tenantId: scope.tenantId, storeId } });
  return s ? { activeRunId: s.activeRunId, rebuildingRunId: s.rebuildingRunId } : null;
}

/** 当前生效的 run；店铺第一次计算时创建 INITIAL run（并发创建时以先建成的为准） */
export async function getActiveRunId(db: Db, scope: TenantScope, storeId: string): Promise<string> {
  const existing = await getRunState(db, scope, storeId);
  if (existing) return existing.activeRunId;
  try {
    return await db.$transaction(async (tx) => {
      const run = await tx.profitRun.create({ data: { tenantId: scope.tenantId, storeId, kind: 'INITIAL', status: 'SUCCEEDED', reason: 'initial', finishedAt: new Date() } });
      await tx.storeProfitState.create({ data: { tenantId: scope.tenantId, storeId, activeRunId: run.id } });
      return run.id;
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const again = await getRunState(db, scope, storeId);
    if (!again) throw e;
    return again.activeRunId;
  }
}

// ——— 订单利润（data-model C3–C5） ———

export interface SaveItem {
  result: OrderProfitResult;
  orderNo: string;
  /** 子订单号（009，冗余到 OrderProfit 供查询和订单追溯）；拼多多为空字符串 */
  lineNo: string;
  productId: string;
  skuId: string;
  merchantCode: string | null;
  orderBizDate: string;
  settlementBizDate: string | null;
}

export interface SaveOptions {
  jobId: string;
  /** 写入事件的原因：recalc / promo / refund / reconcile / rebuild … */
  reason: string;
  /** 与哪个 run 的结果比较来决定是否写事件（全量重建时为当前生效的 run），默认与写入的 run 相同 */
  compareRunId?: string;
}

export interface SaveSummary {
  /** 结果有变化、实际写入的订单数 */
  touched: number;
  /** 写入前后涉及的下单日与结算日（供日汇总重算） */
  orderDates: Set<string>;
  settlementDates: Set<string>;
}

/** JSON 的规范形式：键排序（jsonb 读出来的键顺序与写入时不同） */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

const f4 = (d: { toFixed(n: number): string } | null) => (d === null ? null : d.toFixed(4));

function signatureOfResult(i: SaveItem): string {
  const r = i.result;
  return canonical({
    status: r.status,
    costMissing: r.costMissing,
    promoPending: r.promoPending,
    income: f4(r.income),
    estimatedProfit: f4(r.estimatedProfit),
    actualProfit: f4(r.actualProfit),
    platformSettlementNet: f4(r.platformSettlementNet),
    prePromoProfit: f4(r.prePromoProfit),
    settlementBizDate: i.settlementBizDate,
    components: r.components
      .map((c) => ({ feeKind: c.feeKind, basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params }))
      .sort((a, b) => (`${a.feeKind}|${a.basis}` < `${b.feeKind}|${b.basis}` ? -1 : 1)),
  });
}

type Stored = OrderProfit & { components: OrderProfitComponent[] };

function signatureOfStored(p: Stored): string {
  return canonical({
    status: p.status,
    costMissing: p.costMissing,
    promoPending: p.promoPending,
    income: f4(p.income),
    estimatedProfit: f4(p.estimatedProfit),
    actualProfit: f4(p.actualProfit),
    platformSettlementNet: f4(p.platformSettlementNet),
    prePromoProfit: f4(p.prePromoProfit),
    settlementBizDate: p.settlementBizDate ? ymd(p.settlementBizDate) : null,
    components: p.components
      .map((c) => ({ feeKind: c.feeKind, basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params }))
      .sort((a, b) => (`${a.feeKind}|${a.basis}` < `${b.feeKind}|${b.basis}` ? -1 : 1)),
  });
}

const snapshot = (s: { status: string; estimatedProfit: string | null; actualProfit: string | null }): Prisma.InputJsonValue => ({
  status: s.status,
  estimatedProfit: s.estimatedProfit,
  actualProfit: s.actualProfit,
});

async function loadStored(db: DbLike, scope: TenantScope, runId: string, orderIds: readonly string[]): Promise<Map<string, Stored>> {
  const out = new Map<string, Stored>();
  for (let i = 0; i < orderIds.length; i += 2000) {
    const list = await db.orderProfit.findMany({
      where: { tenantId: scope.tenantId, runId, orderId: { in: orderIds.slice(i, i + 2000) } },
      include: { components: true },
    });
    for (const p of list) out.set(p.orderId, p);
  }
  return out;
}

/**
 * 保存一批订单的计算结果（005 T017）：只写入结果有变化的订单（calcVersion 加 1、费用项整体替换），
 * 状态或利润有变化时写一条 OrderProfitEvent（before / after）。全部在一个事务里完成。
 */
export async function saveResults(db: Db, scope: TenantScope, storeId: string, runId: string, items: readonly SaveItem[], opt: SaveOptions): Promise<SaveSummary> {
  const ids = items.map((i) => i.result.orderId);
  const stored = await loadStored(db, scope, runId, ids);
  const compare = opt.compareRunId && opt.compareRunId !== runId ? await loadStored(db, scope, opt.compareRunId, ids) : stored;

  const summary: SaveSummary = { touched: 0, orderDates: new Set(), settlementDates: new Set() };
  const creates: Prisma.OrderProfitCreateManyInput[] = [];
  const updates: Array<{ id: string; data: Prisma.OrderProfitUpdateManyMutationInput }> = [];
  const components: Prisma.OrderProfitComponentCreateManyInput[] = [];
  const events: Prisma.OrderProfitEventCreateManyInput[] = [];

  for (const item of items) {
    const r = item.result;
    const old = stored.get(r.orderId);
    if (old && signatureOfResult(item) === signatureOfStored(old)) continue;
    summary.touched++;
    summary.orderDates.add(item.orderBizDate);
    if (item.settlementBizDate) summary.settlementDates.add(item.settlementBizDate);
    if (old) {
      summary.orderDates.add(ymd(old.orderBizDate));
      if (old.settlementBizDate) summary.settlementDates.add(ymd(old.settlementBizDate));
    }

    const row = {
      status: r.status,
      costMissing: r.costMissing,
      promoPending: r.promoPending,
      orderBizDate: day(item.orderBizDate),
      settlementBizDate: item.settlementBizDate ? day(item.settlementBizDate) : null,
      income: r.income.toFixed(4),
      estimatedProfit: r.estimatedProfit.toFixed(4),
      actualProfit: r.actualProfit?.toFixed(4) ?? null,
      platformSettlementNet: r.platformSettlementNet?.toFixed(4) ?? null,
      prePromoProfit: r.prePromoProfit.toFixed(4),
      lastJobId: opt.jobId,
      updatedAt: new Date(),
    };
    const id = old?.id ?? randomUUID();
    if (old) updates.push({ id, data: { ...row, calcVersion: { increment: 1 } } });
    else
      creates.push({
        id,
        tenantId: scope.tenantId,
        storeId,
        runId,
        orderId: r.orderId,
        orderNo: item.orderNo,
        lineNo: item.lineNo,
        productId: item.productId,
        skuId: item.skuId,
        merchantCode: item.merchantCode,
        ...row,
      });
    for (const c of r.components) {
      components.push({ tenantId: scope.tenantId, orderProfitId: id, feeKind: c.feeKind, basis: c.basis, amount: c.amount.toFixed(4), source: c.source, params: c.params });
    }

    const prev = compare.get(r.orderId);
    const after = { status: r.status, estimatedProfit: r.estimatedProfit.toFixed(4), actualProfit: r.actualProfit?.toFixed(4) ?? null };
    const before = prev ? { status: prev.status, estimatedProfit: prev.estimatedProfit.toFixed(4), actualProfit: prev.actualProfit?.toFixed(4) ?? null } : null;
    if (!before || before.status !== after.status || before.estimatedProfit !== after.estimatedProfit || before.actualProfit !== after.actualProfit) {
      events.push({
        tenantId: scope.tenantId,
        storeId,
        orderId: r.orderId,
        runId,
        fromStatus: before?.status ?? null,
        toStatus: r.status,
        reason: before ? opt.reason : 'created',
        ...(before ? { before: snapshot(before) } : {}),
        after: snapshot(after),
        triggeredBy: opt.jobId,
      });
    }
  }
  if (summary.touched === 0) return summary;

  await db.$transaction(
    async (tx) => {
      for (let i = 0; i < creates.length; i += 1000) await tx.orderProfit.createMany({ data: creates.slice(i, i + 1000) });
      for (const u of updates) await tx.orderProfit.updateMany({ where: { tenantId: scope.tenantId, id: u.id }, data: u.data });
      const updatedIds = updates.map((u) => u.id);
      for (let i = 0; i < updatedIds.length; i += 2000) {
        await tx.orderProfitComponent.deleteMany({ where: { tenantId: scope.tenantId, orderProfitId: { in: updatedIds.slice(i, i + 2000) } } });
      }
      for (let i = 0; i < components.length; i += 2000) await tx.orderProfitComponent.createMany({ data: components.slice(i, i + 2000) });
      for (let i = 0; i < events.length; i += 2000) await tx.orderProfitEvent.createMany({ data: events.slice(i, i + 2000) });
    },
    { timeout: 300_000 },
  );
  return summary;
}
