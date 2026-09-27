import { afterAll, describe, expect, it } from 'vitest';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { DbQuotaChecker } from '../../../src/tenancy/quota.js';
import { closeShared } from '../auth/helpers.js';
import { diagnosisDeps, NOW, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

afterAll(closeShared);

/** 007 T058：体检配额用 001 的正式实现 */
describe('体检配额（007 T058）', () => {
  it('免费版每月 3 次，第 4 次 429 带重置日期；模型不可用改用模板时不计次数；每周自动体检不占手动次数；内测套餐手动次数不限', async () => {
    const free = await seedDiagnosis({ plan: 'FREE' });
    await free.deps.db.store.updateMany({ where: { tenantId: free.tenantId, id: free.stores[1] as string }, data: { status: 'UNBOUND' } });
    const quota = new DbQuotaChecker(free.deps.db, free.auth.deps.redis, () => NOW);
    const ok = diagnosisDeps(free, { quota }).deps;
    const down = diagnosisDeps(free, { quota, script: [[{ error: 'SERVER' }]] }).deps;
    const scope = tenantScope(free.tenantId);
    const once = async (deps: typeof ok) => {
      const r = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' });
      await runDiagnosis(deps, { tenantId: free.tenantId, runId: r.runId });
      return free.deps.db.diagnosisRun.findFirstOrThrow({ where: { tenantId: free.tenantId, id: r.runId } });
    };
    expect((await once(down)).charged).toBe(false);
    for (let i = 0; i < 3; i++) expect((await once(ok)).charged).toBe(true);
    await expect(startRun(ok, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' })).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED', extra: { resetAt: '2026-10-01' } });
    // 每周自动体检用 autoDiagnosisPerWeek，不受手动次数影响
    expect(await quota.checkAutoDiagnosis(scope)).toEqual({ ok: true });
    expect((await quota.checkAutoDiagnosis(scope)).ok).toBe(false);

    const beta = await seedDiagnosis();
    const bq = new DbQuotaChecker(beta.deps.db, beta.auth.deps.redis, () => NOW);
    const bd = diagnosisDeps(beta, { quota: bq }).deps;
    for (let i = 0; i < 4; i++) {
      const r = await startRun(bd, tenantScope(beta.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
      await runDiagnosis(bd, { tenantId: beta.tenantId, runId: r.runId });
    }
    expect(await beta.deps.db.diagnosisRun.count({ where: { tenantId: beta.tenantId, charged: true } })).toBe(4);
  });
});
