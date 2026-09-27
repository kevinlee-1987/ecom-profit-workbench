import type { Report } from '../../diagnosis/types.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { PushDeps } from '../deps.js';
import { reportMessage } from '../templates/index.js';
import { enqueuePush } from './enqueue.service.js';

/**
 * 体检完成后推送报告摘要（007 T034）：dedupeKey `report:{runId}`，同一份报告只推一次。
 * 开关：手动体检看 enabledReport；每周自动体检只看 enabledWeeklyAuto。推送失败不影响体检本身。
 */
export async function pushReport(deps: Pick<PushDeps, 'db' | 'queue' | 'appBaseUrl'>, scope: TenantScope, runId: string): Promise<string | null> {
  const run = await deps.db.diagnosisRun.findFirst({ where: { tenantId: scope.tenantId, id: runId, status: 'DONE' } });
  if (!run?.report) return null;
  const report = run.report as unknown as Report;
  const stores = await deps.db.store.findMany({ where: { tenantId: scope.tenantId, id: { in: run.storeIds } }, select: { name: true } });
  const storeLabel = stores.length === 1 ? (stores[0]?.name ?? '') : `全部店铺（${stores.length} 家）`;
  const content = reportMessage({
    trigger: run.trigger,
    storeLabel,
    period: { from: report.period.from, to: report.period.to, hasCompare: report.period.compareFrom !== undefined },
    summary: report.summary,
    issues: report.issues,
    template: run.generator === 'TEMPLATE',
    url: `${deps.appBaseUrl}/diagnosis/${run.id}`,
  });
  return enqueuePush(deps, scope, { type: 'REPORT', dedupeKey: `report:${run.id}`, refId: run.id, content, switch: run.trigger === 'MANUAL' ? 'report' : 'weeklyAuto' });
}
