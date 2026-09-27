import { systemDashboardScope } from '../../dashboard/access.js';
import { addDays, beijingToday } from '../../dashboard/filter.js';
import { alert } from '../../shared/alert.js';
import { HttpError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { now as clockNow, type DiagnosisDeps } from '../deps.js';
import { createRun, expireStaleRuns } from '../repo/run.repo.js';

/**
 * 发起体检（007 T023、research R6）：请求线程里只做校验 → 配额预检（不扣）→ 写 QUEUED 的 DiagnosisRun → 入队。
 * 同一租户已有进行中的体检时返回那一条（不重复扣次数）；手动体检优先级高于每周自动体检。
 */
export const DAYS = [7, 30] as const;
export type Days = (typeof DAYS)[number];

export interface StartRunInput {
  storeIds: readonly string[] | 'all';
  days: number;
  trigger: 'MANUAL' | 'WEEKLY_AUTO';
  requestedBy?: string | null;
}

/** 统计期截止到昨天（北京时间）；对比期为紧邻的前一段同长度区间，超出可查看范围时不做对比（data-model §7） */
export function periodsFor(days: number, now: Date, visibleFrom: string | null) {
  const to = addDays(beijingToday(now), -1);
  const from = addDays(to, -(days - 1));
  const compareTo = addDays(from, -1);
  const compareFrom = addDays(compareTo, -(days - 1));
  const compare = visibleFrom !== null && compareFrom < visibleFrom ? null : { from: compareFrom, to: compareTo };
  return { period: { from, to, days }, compare };
}

/** ISO 周（北京时间），如 2026-W40 */
export function isoWeek(now: Date): string {
  const d = new Date(`${beijingToday(now)}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export async function startRun(deps: DiagnosisDeps, scope: TenantScope, p: StartRunInput): Promise<{ runId: string; status: string; existing: boolean }> {
  const now = clockNow(deps);
  if (!(DAYS as readonly number[]).includes(p.days)) throw new HttpError(400, 'VALIDATION', '统计期只能是 7 天或 30 天');
  if (p.storeIds !== 'all' && (p.storeIds.length === 0 || p.storeIds.length > 20)) throw new HttpError(400, 'VALIDATION', '一次体检 1–20 家店铺');
  const visible = await deps.visible.get(scope);
  if (visible.visibleDays !== null && p.days > visible.visibleDays) throw new HttpError(400, 'VALIDATION', `当前套餐可查看最近 ${visible.visibleDays} 天，体检统计期不能超过 ${visible.visibleDays} 天`);
  // 店铺必须都属于本租户且 ACTIVE（否则 404）；all 取当时的全部 ACTIVE 店铺
  const ds = await systemDashboardScope(deps, scope.tenantId, p.storeIds === 'all' ? undefined : p.storeIds);
  if (ds.storeIds.length === 0) throw new HttpError(400, 'VALIDATION', '还没有可以体检的店铺');

  if (p.trigger === 'MANUAL') {
    const q = await deps.quota.peekAiDiagnosis(scope);
    if (!q.ok) throw new HttpError(429, 'QUOTA_EXCEEDED', `本月体检次数已用完，${q.resetAt} 重置`, { resetAt: q.resetAt });
  }

  if ((await expireStaleRuns(deps.db, scope, now)) > 0) await alert(deps.redis, { code: 'DIAGNOSIS_STALE', tenantId: scope.tenantId, details: {} });
  const { period, compare } = periodsFor(p.days, now, visible.visibleFrom);
  const { run, existing } = await createRun(deps.db, scope, {
    trigger: p.trigger,
    requestedBy: p.requestedBy ?? null,
    storeIds: ds.storeIds,
    periodFrom: new Date(`${period.from}T00:00:00Z`),
    periodTo: new Date(`${period.to}T00:00:00Z`),
    compareFrom: compare ? new Date(`${compare.from}T00:00:00Z`) : null,
    compareTo: compare ? new Date(`${compare.to}T00:00:00Z`) : null,
    isoWeek: p.trigger === 'WEEKLY_AUTO' ? isoWeek(now) : null,
    createdAt: now,
  });
  if (!existing) {
    await deps.queue.add('diagnosis.run', { tenantId: scope.tenantId, runId: run.id }, { jobId: `diagnosis|${run.id}`, priority: p.trigger === 'MANUAL' ? 1 : 10 });
  }
  return { runId: run.id, status: run.status, existing };
}
