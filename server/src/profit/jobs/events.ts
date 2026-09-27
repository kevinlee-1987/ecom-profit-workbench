import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { EventBus } from '../../shared/events.js';
import { log } from '../../shared/log.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';
import type { ProfitDeps } from '../deps.js';
import { enqueue, PROFIT_EVENTS_QUEUE } from './queue.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const MAX_DATES_PER_JOB = 366;

const ingestCompleted = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1), kind: z.enum(['ORDER', 'BILL', 'PROMO', 'PRODUCT']), dateFrom: date, dateTo: date });
const costChanged = z.object({
  tenantId: z.string().min(1),
  storeId: z.string().optional(),
  keys: z.array(z.object({ keyType: z.enum(['MERCHANT_CODE', 'SKU_ID', 'PRODUCT_ID']), keyValue: z.string().min(1), storeId: z.string().optional() })).max(20_000),
  effectiveFrom: date,
});
const configChanged = z.object({
  tenantId: z.string().min(1),
  storeId: z.string().min(1),
  what: z.enum(['FEE_RULE', 'SELLER_FEE']),
  productId: z.string().optional(),
  effectiveFrom: date,
  fields: z.array(z.enum(['waybill', 'packaging', 'returnRecovery'])).optional(),
});
const rebuildRequested = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1), dateFrom: date.optional(), dateTo: date.optional(), reason: z.string().min(1) });

/** dateFrom..dateTo 的每一天（最多 400 天） */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < 400; t += 86_400_000) out.push(ymd(new Date(t)));
  return out;
}

async function enqueueRecalc(deps: ProfitDeps, scope: TenantScope, storeId: string, dates: readonly string[], reason: string, source: string): Promise<void> {
  const sorted = [...new Set(dates)].sort();
  for (let i = 0; i < sorted.length; i += MAX_DATES_PER_JOB) {
    const part = sorted.slice(i, i + MAX_DATES_PER_JOB);
    await enqueue(deps.queue, 'recalc-orders', { tenantId: scope.tenantId, storeId, dates: part, reason }, `${part[0]}~${part[part.length - 1]}`, source);
  }
}

/** 按订单条件找出每家店铺受影响的下单日 */
async function affectedDates(deps: ProfitDeps, where: Prisma.OrderWhereInput): Promise<Map<string, string[]>> {
  const rows = await deps.db.order.findMany({ where: { ...where, paidAt: { not: null } }, distinct: ['storeId', 'bizDate'], select: { storeId: true, bizDate: true } });
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.storeId, [...(out.get(r.storeId) ?? []), ymd(r.bizDate)]);
  return out;
}

/** ingest.completed（003）：订单 → 重算；推广 → 分摊；账单 → 对账。商品数据不影响利润 */
export async function onIngestCompleted(deps: ProfitDeps, payload: unknown, source: string): Promise<void> {
  const p = ingestCompleted.parse(payload);
  const scope = tenantScope(p.tenantId);
  const dates = daysBetween(p.dateFrom, p.dateTo);
  if (p.kind === 'ORDER') await enqueueRecalc(deps, scope, p.storeId, dates, 'recalc', source);
  else if (p.kind === 'PROMO') await enqueue(deps.queue, 'allocate-promo', { tenantId: p.tenantId, storeId: p.storeId, dates }, `${p.dateFrom}~${p.dateTo}`, source);
  else if (p.kind === 'BILL') await enqueue(deps.queue, 'reconcile', { tenantId: p.tenantId, storeId: p.storeId, dateFrom: p.dateFrom, dateTo: p.dateTo }, `${p.dateFrom}~${p.dateTo}`, source);
}

/**
 * cost.changed（004，005 T071）：按键找出受影响的订单（商家编码 / SKU ID / 商品 ID；共用键影响该租户所有店铺），
 * 从 effectiveFrom 起重算。
 */
export async function onCostChanged(deps: ProfitDeps, payload: unknown, source: string): Promise<void> {
  const p = costChanged.parse(payload);
  const scope = tenantScope(p.tenantId);
  const field = { MERCHANT_CODE: 'merchantCode', SKU_ID: 'skuId', PRODUCT_ID: 'productId' } as const;
  const or: Prisma.OrderWhereInput[] = p.keys.map((k) => ({ [field[k.keyType]]: k.keyValue, ...(k.storeId ? { storeId: k.storeId } : {}) }));
  if (or.length === 0) return;
  const byStore = await affectedDates(deps, { tenantId: scope.tenantId, bizDate: { gte: new Date(`${p.effectiveFrom}T00:00:00Z`) }, OR: or });
  for (const [storeId, dates] of byStore) await enqueueRecalc(deps, scope, storeId, dates, 'cost', source);
}

/**
 * config.changed（FEE_RULE 来自 005，SELLER_FEE 来自 004）：从 effectiveFrom 起重算该店铺（或该商品）的订单；
 * 只改了退货可回收比例时，只重算退货退款订单（FR-020）。
 */
export async function onConfigChanged(deps: ProfitDeps, payload: unknown, source: string): Promise<void> {
  const p = configChanged.parse(payload);
  const scope = tenantScope(p.tenantId);
  const onlyReturns = p.fields !== undefined && p.fields.length > 0 && p.fields.every((f) => f === 'returnRecovery');
  const byStore = await affectedDates(deps, {
    tenantId: scope.tenantId,
    storeId: p.storeId,
    bizDate: { gte: new Date(`${p.effectiveFrom}T00:00:00Z`) },
    ...(p.productId ? { productId: p.productId } : {}),
    ...(onlyReturns ? { refundType: 'RETURN_REFUND' } : {}),
  });
  for (const [storeId, dates] of byStore) await enqueueRecalc(deps, scope, storeId, dates, 'config', source);
}

/** rebuild.requested：配额已在发起时校验（运营方的 reparse 不校验配额），这里只入队 */
export async function onRebuildRequested(deps: ProfitDeps, payload: unknown, source: string): Promise<void> {
  const p = rebuildRequested.parse(payload);
  await enqueue(
    deps.queue,
    'full-rebuild',
    { tenantId: p.tenantId, storeId: p.storeId, reason: p.reason, ...(p.dateFrom ? { dateFrom: p.dateFrom } : {}), ...(p.dateTo ? { dateTo: p.dateTo } : {}) },
    'rebuild',
    source,
  );
  log('info', 'profit.rebuild-requested', { tenantId: p.tenantId, storeId: p.storeId, reason: p.reason.slice(0, 100) });
}

/** 在 worker 启动时登记 005 的事件订阅（队列 profit-events） */
export function subscribeProfitEvents(bus: Pick<EventBus, 'subscribe'>, deps: ProfitDeps): void {
  const src = (id: string | undefined) => id ?? randomUUID();
  bus.subscribe('ingest.completed', PROFIT_EVENTS_QUEUE, (payload, job) => onIngestCompleted(deps, payload, src(job.id)));
  bus.subscribe('cost.changed', PROFIT_EVENTS_QUEUE, (payload, job) => onCostChanged(deps, payload, src(job.id)));
  bus.subscribe('config.changed', PROFIT_EVENTS_QUEUE, (payload, job) => onConfigChanged(deps, payload, src(job.id)));
  bus.subscribe('rebuild.requested', PROFIT_EVENTS_QUEUE, (payload, job) => onRebuildRequested(deps, payload, src(job.id)));
}
