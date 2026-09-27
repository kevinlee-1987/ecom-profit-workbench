import { alert } from '../../shared/alert.js';
import { log } from '../../shared/log.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { now as clockNow, type DiagnosisDeps } from '../deps.js';
import { STALE_RUN_MS } from '../repo/run.repo.js';
import { isoWeek, startRun } from '../services/run.service.js';

/**
 * 每周自动体检（007 T040）：每周一 9:00–23:00（北京时间）每小时触发，为开启了「每周自动体检」的租户各发起一次 7 天体检。
 * - 本周已执行过（唯一索引 (tenantId, isoWeek)）的租户直接跳过，重复触发不会再扣每周额度
 * - 先排除没有 ACTIVE 店铺、正有体检在进行的租户，再扣每周额度，避免扣了额度却没发起；被跳过的租户下一个整点再试
 * - 用 checkAutoDiagnosis 校验套餐的 autoDiagnosisPerWeek，不占手动体检次数
 * - 优先级低于手动体检（priority 10）；单个租户失败只告警
 */
export async function weeklyFanout(deps: DiagnosisDeps, opts: { tenantIds?: string[] } = {}): Promise<number> {
  const now = clockNow(deps);
  const week = isoWeek(now);
  // tenantIds 只供测试限定范围
  const only = opts.tenantIds ?? null;
  const staleBefore = new Date(now.getTime() - STALE_RUN_MS);
  const tenants = await deps.db.$queryRaw<Array<{ tenantId: string }>>`
    SELECT c."tenantId" FROM "PushConfig" c
    WHERE c."enabledWeeklyAuto" = true AND (${only}::text[] IS NULL OR c."tenantId" = ANY(${only}::text[]))
      AND NOT EXISTS (SELECT 1 FROM "DiagnosisRun" r WHERE r."tenantId" = c."tenantId" AND r."trigger" = 'WEEKLY_AUTO' AND r."isoWeek" = ${week})
      AND NOT EXISTS (SELECT 1 FROM "DiagnosisRun" r WHERE r."tenantId" = c."tenantId" AND r."status" IN ('QUEUED', 'GATHERING', 'WRITING') AND r."createdAt" >= ${staleBefore})
      AND EXISTS (SELECT 1 FROM "Store" s WHERE s."tenantId" = c."tenantId" AND s."status" = 'ACTIVE')`;
  let n = 0;
  for (const { tenantId } of tenants) {
    const scope = tenantScope(tenantId);
    try {
      const q = await deps.quota.checkAutoDiagnosis(scope);
      if (!q.ok) continue;
      const r = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'WEEKLY_AUTO' });
      if (!r.existing) n++;
    } catch (e) {
      await alert(deps.redis, { code: 'DIAGNOSIS_WEEKLY_FAILED', tenantId, details: { error: e instanceof Error ? e.name : 'unknown' } });
      log('warn', 'diagnosis.weekly-failed', { tenantId, error: e instanceof Error ? e.message : 'unknown' });
    }
  }
  return n;
}
