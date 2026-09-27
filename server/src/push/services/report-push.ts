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
  const stores = await deps.db.store.findMany({ where: { tenantId: scope.tenantId, id: { in: run.storeIds } }, select: { id: true, name: true } });
  const byId = new Map(stores.map((s) => [s.id, s.name]));
  const storeLabel = storeListLabel(run.storeIds.flatMap((id) => byId.get(id) ?? []));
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

/** 体检范围的店铺名：最多列 3 家，更多时「等 N 家」（体检可能只选了部分店铺，不能写成「全部店铺」） */
export function storeListLabel(names: readonly string[]): string {
  const head = names.slice(0, 3).join('、');
  return names.length > 3 ? `${head} 等 ${names.length} 家` : head;
}
