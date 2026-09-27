import type { Db } from '../../shared/db.js';
import { notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { getRun, listRuns } from '../repo/run.repo.js';
import type { Finding, Report } from '../types.js';

/**
 * 体检历史与报告（007 contracts/http-api.md 第 1 节）。不返回代号表、校验日志、模型用量；
 * 其他租户的 runId 与不存在的 runId 一样返回 404。
 */
const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function storeNames(db: Db, scope: TenantScope, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.store.findMany({ where: { tenantId: scope.tenantId, id: { in: [...ids] } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function listRunsView(db: Db, scope: TenantScope, page: number) {
  const runs = await listRuns(db, scope, Math.max(1, page));
  const names = await storeNames(db, scope, [...new Set(runs.flatMap((r) => r.storeIds))]);
  return {
    page,
    items: runs.map((r) => ({
      runId: r.id,
      trigger: r.trigger,
      storeNames: r.storeIds.map((id) => names.get(id) ?? '已删除的店铺'),
      period: { from: ymd(r.periodFrom), to: ymd(r.periodTo) },
      status: r.status,
      generator: r.generator,
      templateReason: r.templateReason,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export async function getRunView(db: Db, scope: TenantScope, runId: string) {
  const run = await getRun(db, scope, runId);
  if (!run) throw notFoundError('体检');
  const base = { runId: run.id, trigger: run.trigger, status: run.status, createdAt: run.createdAt.toISOString(), startedAt: run.startedAt?.toISOString() ?? null };
  if (run.status === 'FAILED') return { ...base, message: '体检失败，请稍后重试（不扣次数）' };
  if (run.status !== 'DONE') return base;
  const names = await storeNames(db, scope, [...run.storeIds, ...run.rebuildingStoreIds]);
  const findings = (run.findings as unknown as Finding[]).map((f) => ({
    checkId: f.checkId,
    category: f.category,
    storeId: f.storeId,
    severity: f.severity,
    facts: f.facts.map((x) => ({ key: x.key, kind: x.kind, text: x.text, label: x.label, subject: x.subject ? { kind: x.subject.kind, name: x.subject.name } : null })),
    insufficientReason: f.insufficientReason ?? null,
  }));
  return {
    ...base,
    report: run.report as unknown as Report,
    findings,
    generator: run.generator,
    templateReason: run.templateReason,
    storeNames: run.storeIds.map((id) => names.get(id) ?? '已删除的店铺'),
    rebuildingStoreNames: run.rebuildingStoreIds.map((id) => names.get(id) ?? id),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}
