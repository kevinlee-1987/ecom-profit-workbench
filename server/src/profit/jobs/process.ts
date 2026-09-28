import { log } from '../../shared/log.js';
import { lockRetryDelayMs } from '../../shared/lock.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { ProfitDeps } from '../deps.js';
import { getActiveRunId } from '../repo/order-profit.repo.js';
import { aggregateDays } from './aggregate-daily.js';
import { computeBreakeven, yesterdayShanghai } from './breakeven.js';
import { guardStore } from './guard.js';
import { enqueue, PROFIT_JOBS, type ProfitJobName } from './queue.js';
import { cleanupRuns, fullRebuild } from './rebuild.js';
import { recomputeDays, type RecomputeSummary } from './recompute.js';
import { lockStore, REBUILD_LOCK_TTL_MS } from './store-lock.js';
import { reconcileRange } from './unmatched-bills.js';

/** 拿不到店铺锁：延迟 5–30 秒再执行（research R7），由 worker 转成 moveToDelayed */
export class ProfitRetryLaterError extends Error {
  constructor(readonly delayMs: number) {
    super(`店铺正在计算，${Math.round(delayMs / 1000)} 秒后重试`);
    this.name = 'ProfitRetryLaterError';
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function datesOfOrders(deps: ProfitDeps, scope: TenantScope, storeId: string, orderIds: readonly string[]): Promise<string[]> {
  const rows = await deps.db.order.findMany({ where: { tenantId: scope.tenantId, storeId, id: { in: [...orderIds] } }, select: { bizDate: true } });
  return [...new Set(rows.map((r) => ymd(r.bizDate)))];
}

/** 重算之后：重新汇总受影响的日期（下单日和结算日），再算保本 ROI */
async function finish(deps: ProfitDeps, scope: TenantScope, storeId: string, runId: string, r: RecomputeSummary, extra: readonly string[] = []): Promise<void> {
  const dates = [...new Set([...r.orderDates, ...r.settlementDates, ...extra])];
  if (dates.length > 0) await aggregateDays(deps.db, scope, storeId, runId, dates);
  await computeBreakeven(deps.db, scope, storeId, runId, yesterdayShanghai());
}

/**
 * 执行一个利润任务（005 T021）：租户守卫 → 店铺锁 → 在当前生效的 run 上执行 → 结构化日志
 * `{jobName, tenantId, storeId, durationMs, ordersTouched, outcome}`。
 */
export async function runProfitJob(deps: ProfitDeps, name: ProfitJobName, data: unknown, jobId: string): Promise<{ ordersTouched: number }> {
  const payload = PROFIT_JOBS[name].parse(data);
  const { scope, store } = await guardStore(deps.stores, payload);
  const storeId = payload.storeId;
  const lock = await lockStore(deps.redis, storeId, name === 'full-rebuild' ? REBUILD_LOCK_TTL_MS : undefined);
  if (!lock) throw new ProfitRetryLaterError(lockRetryDelayMs());
  const started = Date.now();
  let ordersTouched = 0;
  let outcome = 'ok';
  try {
    const runId = await getActiveRunId(deps.db, scope, storeId);
    const opt = { jobId, store };
    switch (name) {
      case 'recalc-orders': {
        const p = PROFIT_JOBS['recalc-orders'].parse(data);
        const r = await recomputeDays(deps.db, deps.redis, scope, storeId, runId, p.dates, { ...opt, reason: p.reason });
        ordersTouched = r.touched;
        await finish(deps, scope, storeId, runId, r);
        break;
      }
      case 'allocate-promo': {
        const p = PROFIT_JOBS['allocate-promo'].parse(data);
        const r = await recomputeDays(deps.db, deps.redis, scope, storeId, runId, p.dates, { ...opt, reason: 'promo' });
        ordersTouched = r.touched;
        await finish(deps, scope, storeId, runId, r, p.dates); // 未分摊推广费可能变化
        break;
      }
      case 'apply-refunds': {
        const p = PROFIT_JOBS['apply-refunds'].parse(data);
        const r = await recomputeDays(deps.db, deps.redis, scope, storeId, runId, await datesOfOrders(deps, scope, storeId, p.orderIds), { ...opt, reason: 'refund' });
        ordersTouched = r.touched;
        await finish(deps, scope, storeId, runId, r);
        break;
      }
      case 'reconcile': {
        const p = PROFIT_JOBS.reconcile.parse(data);
        const m = await reconcileRange(deps.db, scope, storeId, store, p.dateFrom, p.dateTo);
        const r = await recomputeDays(deps.db, deps.redis, scope, storeId, runId, m.orderDates, { ...opt, reason: 'reconcile' });
        ordersTouched = r.touched;
        await finish(deps, scope, storeId, runId, r, m.unmatchedDates);
        break;
      }
      case 'aggregate-daily': {
        const p = PROFIT_JOBS['aggregate-daily'].parse(data);
        await aggregateDays(deps.db, scope, storeId, runId, p.dates);
        break;
      }
      case 'breakeven': {
        const p = PROFIT_JOBS.breakeven.parse(data);
        await computeBreakeven(deps.db, scope, storeId, runId, p.asOfDate ?? yesterdayShanghai());
        break;
      }
      case 'full-rebuild': {
        const p = PROFIT_JOBS['full-rebuild'].parse(data);
        await fullRebuild(deps.db, deps.redis, scope, storeId, {
          jobId,
          store,
          reason: p.reason,
          ...(p.dateFrom ? { dateFrom: p.dateFrom } : {}),
          ...(p.dateTo ? { dateTo: p.dateTo } : {}),
        });
        await enqueue(deps.queue, 'cleanup-runs', { tenantId: scope.tenantId, storeId }, 'after-rebuild', jobId);
        break;
      }
      case 'cleanup-runs':
        await cleanupRuns(deps.db, scope, storeId);
        break;
    }
  } catch (e) {
    outcome = e instanceof Error ? e.name : 'error';
    throw e;
  } finally {
    await lock.release();
    log('info', 'profit.job', { jobName: name, tenantId: scope.tenantId, storeId, durationMs: Date.now() - started, ordersTouched, outcome });
  }
  return { ordersTouched };
}
