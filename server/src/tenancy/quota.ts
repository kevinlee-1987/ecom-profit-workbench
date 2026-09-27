import type { Db, Tx } from '../shared/db.js';
import type { QuotaChecker, QuotaResult } from '../shared/quota.js';
import type { Redis } from '../shared/redis.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import { getCurrentPlan } from './plans.js';

/**
 * QuotaChecker 的正式实现（001 research R11，T045）：
 * - 按月的额度（全量重建、AI 体检）用 UsageCounter 原子扣减：`UPDATE ... SET count = count + 1 WHERE count < limit RETURNING`
 * - 每周自动体检按自然周（北京时间周一开始）
 * - 上传频率（同店同类报表每小时）放在 Redis
 * - 运营方发起的操作（operatorInitiated）不计配额
 */
const SH = 8 * 3_600_000;
const shanghaiYmd = (d: Date) => new Date(d.getTime() + SH).toISOString().slice(0, 10);

/** 本月 1 日（北京时间）与下月 1 日 */
export function monthPeriod(now: Date): { start: string; resetAt: string } {
  const [y, m] = shanghaiYmd(now).split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start: `${y}-${String(m).padStart(2, '0')}-01`, resetAt: next };
}

/** 本周一（北京时间）与下周一 */
export function weekPeriod(now: Date): { start: string; resetAt: string } {
  const today = new Date(`${shanghaiYmd(now)}T00:00:00Z`);
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * 86_400_000);
  return { start: monday.toISOString().slice(0, 10), resetAt: new Date(monday.getTime() + 7 * 86_400_000).toISOString().slice(0, 10) };
}

type Metric = 'REBUILD' | 'AI_DIAGNOSIS' | 'AUTO_DIAGNOSIS';

/** 原子扣减一次；limit 为 null 表示不限。返回扣减后的次数，额度用完返回 null */
export async function consumeUsage(db: Db | Tx, scope: TenantScope, metric: Metric, periodStart: string, limit: number | null): Promise<number | null> {
  if (limit === null) return 0;
  const period = new Date(`${periodStart}T00:00:00Z`);
  await db.$executeRaw`
    INSERT INTO "UsageCounter" ("id", "tenantId", "metric", "periodStart", "count")
    VALUES (gen_random_uuid()::text, ${scope.tenantId}, ${metric}, ${period}, 0)
    ON CONFLICT ("tenantId", "metric", "periodStart") DO NOTHING`;
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    UPDATE "UsageCounter" SET "count" = "count" + 1
    WHERE "tenantId" = ${scope.tenantId} AND "metric" = ${metric} AND "periodStart" = ${period} AND "count" < ${limit}
    RETURNING "count"`;
  return rows[0]?.count ?? null;
}

export async function usedCount(db: Db | Tx, scope: TenantScope, metric: Metric, periodStart: string): Promise<number> {
  const row = await db.usageCounter.findFirst({ where: { tenantId: scope.tenantId, metric, periodStart: new Date(`${periodStart}T00:00:00Z`) }, select: { count: true } });
  return row?.count ?? 0;
}

export interface AiQuota {
  ok: boolean;
  limit: number | null;
  used: number;
  resetAt: string;
}

export class DbQuotaChecker implements QuotaChecker {
  constructor(
    private readonly db: Db,
    private readonly redis: Redis,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async checkUpload(scope: TenantScope, storeId: string, kind: string): Promise<QuotaResult> {
    const limit = (await getCurrentPlan(this.db, scope, this.clock())).limits.uploadsPerHourPerStore;
    if (limit === null) return { ok: true };
    const hour = Math.floor(this.clock().getTime() / 3_600_000);
    const key = `rate:upload:${storeId}:${kind}:${hour}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, 3600);
    return n <= limit ? { ok: true } : { ok: false, retryAfterSec: 3600 - Math.floor((this.clock().getTime() / 1000) % 3600) };
  }

  async checkRebuild(scope: TenantScope, _storeId: string, opt: { operatorInitiated?: boolean } = {}): Promise<QuotaResult> {
    if (opt.operatorInitiated) return { ok: true };
    const now = this.clock();
    const p = monthPeriod(now);
    const limit = (await getCurrentPlan(this.db, scope, now)).limits.rebuildPerMonth;
    const r = await consumeUsage(this.db, scope, 'REBUILD', p.start, limit);
    return r === null ? { ok: false, retryAfterSec: Math.ceil((Date.parse(`${p.resetAt}T00:00:00+08:00`) - now.getTime()) / 1000), resetAt: p.resetAt } : { ok: true };
  }

  /** 只检查不扣减（007 在体检成功生成报告后才扣减，research R6） */
  async peekAiDiagnosis(scope: TenantScope): Promise<AiQuota> {
    const now = this.clock();
    const p = monthPeriod(now);
    const limit = (await getCurrentPlan(this.db, scope, now)).limits.aiDiagnosisPerMonth;
    const used = await usedCount(this.db, scope, 'AI_DIAGNOSIS', p.start);
    return { ok: limit === null || used < limit, limit, used, resetAt: p.resetAt };
  }

  /** 在调用方的事务中原子扣减；额度已用完时返回 ok = false 和下次重置的日期 */
  async consumeAiDiagnosis(scope: TenantScope, tx: Tx, opt: { operatorInitiated?: boolean } = {}): Promise<AiQuota> {
    const now = this.clock();
    const p = monthPeriod(now);
    const limit = (await getCurrentPlan(tx, scope, now)).limits.aiDiagnosisPerMonth;
    if (opt.operatorInitiated) return { ok: true, limit, used: await usedCount(tx, scope, 'AI_DIAGNOSIS', p.start), resetAt: p.resetAt };
    const r = await consumeUsage(tx, scope, 'AI_DIAGNOSIS', p.start, limit);
    return { ok: r !== null, limit, used: r ?? limit ?? 0, resetAt: p.resetAt };
  }

  /** 每周自动体检额度（007 使用） */
  async checkAutoDiagnosis(scope: TenantScope): Promise<QuotaResult> {
    const now = this.clock();
    const p = weekPeriod(now);
    const limit = (await getCurrentPlan(this.db, scope, now)).limits.autoDiagnosisPerWeek;
    const r = await consumeUsage(this.db, scope, 'AUTO_DIAGNOSIS', p.start, limit);
    return r === null ? { ok: false, retryAfterSec: Math.ceil((Date.parse(`${p.resetAt}T00:00:00+08:00`) - now.getTime()) / 1000), resetAt: p.resetAt } : { ok: true };
  }

  /** 绑定前：店铺数没有超过上限 */
  async checkBind(scope: TenantScope): Promise<QuotaResult> {
    const max = (await getCurrentPlan(this.db, scope, this.clock())).limits.maxStores;
    if (max === null) return { ok: true };
    const active = await this.db.store.count({ where: { tenantId: scope.tenantId, status: 'ACTIVE' } });
    return active < max ? { ok: true } : { ok: false, retryAfterSec: 0 };
  }
}
