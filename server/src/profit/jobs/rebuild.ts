import type { Db } from '../../shared/db.js';
import { log } from '../../shared/log.js';
import type { Redis } from '../../shared/redis.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { getActiveRunId } from '../repo/order-profit.repo.js';
import { aggregateDays } from './aggregate-daily.js';
import { computeBreakeven, yesterdayShanghai } from './breakeven.js';
import { recomputeDays } from './recompute.js';
import type { StoreProfile } from './guard.js';

const CHUNK_DAYS = 31;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

function chunks<T>(list: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/**
 * 全量重建（005 T072，research R6）：在新 run 中重算该店铺全部订单，完成后在一个事务里切换 activeRunId，旧 run 标记 SUPERSEDED。
 * 重建期间读接口继续返回旧 run 的结果（rebuildingRunId 不为空时看板提示「重算中」）；失败时新 run 标记 FAILED，不影响旧结果。
 * 说明：请求中的日期范围只记录在 run 上，实际重算该店铺全部日期——新 run 必须包含完整结果才能整体切换。
 * @returns 新 run 的 ID
 */
export async function fullRebuild(
  db: Db,
  redis: Redis,
  scope: TenantScope,
  storeId: string,
  opt: { jobId: string; reason: string; store: StoreProfile; dateFrom?: string; dateTo?: string },
  now: Date = new Date(),
): Promise<string> {
  const activeRunId = await getActiveRunId(db, scope, storeId);
  const run = await db.profitRun.create({
    data: {
      tenantId: scope.tenantId,
      storeId,
      kind: 'FULL_REBUILD',
      status: 'RUNNING',
      reason: opt.reason,
      rangeFrom: opt.dateFrom ? new Date(`${opt.dateFrom}T00:00:00Z`) : null,
      rangeTo: opt.dateTo ? new Date(`${opt.dateTo}T00:00:00Z`) : null,
    },
  });
  await db.storeProfitState.updateMany({ where: { tenantId: scope.tenantId, storeId }, data: { rebuildingRunId: run.id, updatedAt: new Date() } });
  const started = Date.now();
  try {
    const orderDates = (
      await db.order.findMany({ where: { tenantId: scope.tenantId, storeId, paidAt: { not: null } }, distinct: ['bizDate'], select: { bizDate: true } })
    ).map((o) => ymd(o.bizDate));
    const promoDates = (
      await db.promoDaily.findMany({ where: { tenantId: scope.tenantId, storeId }, distinct: ['bizDate'], select: { bizDate: true } })
    ).map((p) => ymd(p.bizDate));
    const dates = [...new Set([...orderDates, ...promoDates])].sort();

    const aggDates = new Set<string>(dates);
    let touched = 0;
    for (const part of chunks(dates, CHUNK_DAYS)) {
      const r = await recomputeDays(db, redis, scope, storeId, run.id, part, { jobId: opt.jobId, reason: 'rebuild', store: opt.store, compareRunId: activeRunId });
      touched += r.touched;
      for (const d of r.settlementDates) aggDates.add(d);
    }
    const unmatched = await db.unmatchedBillFlow.findMany({ where: { tenantId: scope.tenantId, storeId }, distinct: ['bizDate'], select: { bizDate: true } });
    for (const u of unmatched) aggDates.add(ymd(u.bizDate));
    const settled = await db.orderProfit.findMany({
      where: { tenantId: scope.tenantId, runId: run.id, storeId, settlementBizDate: { not: null } },
      distinct: ['settlementBizDate'],
      select: { settlementBizDate: true },
    });
    for (const s of settled) if (s.settlementBizDate) aggDates.add(ymd(s.settlementBizDate));
    for (const part of chunks([...aggDates].sort(), CHUNK_DAYS)) await aggregateDays(db, scope, storeId, run.id, part);
    await computeBreakeven(db, scope, storeId, run.id, yesterdayShanghai(now));

    await db.$transaction([
      db.storeProfitState.updateMany({ where: { tenantId: scope.tenantId, storeId }, data: { activeRunId: run.id, rebuildingRunId: null, updatedAt: new Date() } }),
      db.profitRun.updateMany({ where: { tenantId: scope.tenantId, id: run.id }, data: { status: 'SUCCEEDED', finishedAt: new Date() } }),
      db.profitRun.updateMany({ where: { tenantId: scope.tenantId, id: activeRunId }, data: { status: 'SUPERSEDED' } }),
    ]);
    log('info', 'profit.rebuild', { tenantId: scope.tenantId, storeId, runId: run.id, orders: touched, days: dates.length, durationMs: Date.now() - started });
    return run.id;
  } catch (e) {
    await db.$transaction([
      db.profitRun.updateMany({ where: { tenantId: scope.tenantId, id: run.id }, data: { status: 'FAILED', finishedAt: new Date() } }),
      db.storeProfitState.updateMany({ where: { tenantId: scope.tenantId, storeId, rebuildingRunId: run.id }, data: { rebuildingRunId: null } }),
    ]);
    throw e;
  }
}

/** 删除已被替换（SUPERSEDED）和失败（FAILED）的 run 的全部结果（005 T074） */
export async function cleanupRuns(db: Db, scope: TenantScope, storeId: string): Promise<number> {
  const runs = await db.profitRun.findMany({ where: { tenantId: scope.tenantId, storeId, status: { in: ['SUPERSEDED', 'FAILED'] } }, select: { id: true } });
  for (const { id: runId } of runs) {
    const where = { tenantId: scope.tenantId, runId };
    // 费用项随 OrderProfit 级联删除
    await db.orderProfit.deleteMany({ where });
    await db.profitDaily.deleteMany({ where });
    await db.productBreakeven.deleteMany({ where });
    await db.planProfitability.deleteMany({ where });
    await db.profitRun.deleteMany({ where: { tenantId: scope.tenantId, id: runId } });
  }
  return runs.length;
}
