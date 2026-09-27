import { afterAll, describe, expect, it } from 'vitest';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { getRun } from '../../../src/diagnosis/repo/run.repo.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import { alertKey } from '../../../src/shared/alert.js';
import { setLogSink } from '../../../src/shared/log.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { allowAllQuota, diagnosisDeps, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

afterAll(closeShared);

describe('发给模型的内容不含真实名称（007 T029、research R4）', () => {
  it('请求体中没有店铺名、商品名、计划名、商品 ID、计划 ID、店铺 ID', async () => {
    const env = await seedDiagnosis();
    const { deps, llm } = diagnosisDeps(env, { quota: allowAllQuota() });
    const r = await startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await runDiagnosis(deps, { tenantId: env.tenantId, runId: r.runId });
    const sent = llm[0]?.requests.map((q) => `${q.system}\n${q.user}`).join('\n') ?? '';
    expect(sent.length).toBeGreaterThan(100);
    for (const secret of ['店铺1', '店铺2']) expect(sent).toContain(secret); // 代号
    const names = (await env.deps.db.store.findMany({ where: { tenantId: env.tenantId }, select: { name: true } })).map((s) => s.name);
    // 真实店铺名（「店铺1」这类测试名与代号撞名，只检查 ID）、商品名、计划名、ID
    for (const secret of ['保温杯', '雨伞', '搜索-保温杯主推', '场景-雨伞', 'PL1', 'PL2', ...env.stores]) expect({ secret, leaked: sent.includes(secret) }).toEqual({ secret, leaked: false });
    expect(names.length).toBe(2);
  });

  it('真实名称混进发送内容时（计划名与说明文字撞名）中止调用、告警 LLM_ALIAS_LEAK、改用模板', async () => {
    const env = await seedDiagnosis();
    await env.deps.db.planProfitability.updateMany({ where: { tenantId: env.tenantId, planId: 'PL2' }, data: { planName: '估算亏损' } });
    // 告警 30 分钟内合并，只在首次写日志：先清掉这个告警码的窗口
    const key = alertKey({ code: 'LLM_ALIAS_LEAK' });
    await env.auth.deps.redis.del(key, `alert-meta:${key}`, `alert-count:${key}`);
    const lines: string[] = [];
    const restoreLog = setLogSink((l) => lines.push(l));
    try {
      const { deps, llm } = diagnosisDeps(env, { quota: allowAllQuota() });
      const r = await startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
      await runDiagnosis(deps, { tenantId: env.tenantId, runId: r.runId });
      expect(llm[0]?.requests).toHaveLength(0);
      expect(await getRun(env.deps.db, tenantScope(env.tenantId), r.runId)).toMatchObject({ status: 'DONE', generator: 'TEMPLATE', templateReason: 'LLM_UNAVAILABLE', charged: false });
      expect(lines.some((l) => l.includes('LLM_ALIAS_LEAK'))).toBe(true);
    } finally {
      restoreLog();
    }
  });
});
