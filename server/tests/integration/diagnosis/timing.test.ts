import { afterAll, describe, expect, it } from 'vitest';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { LlmError, staticLlm, type LlmProvider, type LlmRequest } from '../../../src/diagnosis/llm/provider.js';
import { getRun } from '../../../src/diagnosis/repo/run.repo.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { allowAllQuota, diagnosisDeps, goodAnswer, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

afterAll(closeShared);

/**
 * 007 T051、SC-001：从发起到完成 ≤ 60 秒（真实等待，设置 RUN_PERF=1 时才运行）。
 * 超过 55 秒预算改用模板见 us1-run.test.ts 场景 4。
 */
const RUN = process.env.RUN_PERF === '1';

/** 等待 delayMs 后返回合格输出；超过单次调用超时则按超时处理 */
class DelayedProvider implements LlmProvider {
  constructor(
    readonly name: string,
    private readonly delayMs: number,
  ) {}

  async complete(req: LlmRequest) {
    await new Promise((r) => setTimeout(r, Math.min(this.delayMs, req.timeoutMs)));
    if (this.delayMs > req.timeoutMs) throw new LlmError('TIMEOUT', this.name, `${this.name} 超时`);
    return { text: goodAnswer(req), usage: { inputTokens: 0, outputTokens: 0 } };
  }
}

describe.skipIf(!RUN)('体检时限（007 T051）', () => {
  it('模型 20 秒响应；默认模型 25 秒超时后备用模型 20 秒：都在 60 秒内完成', async () => {
    const env = await seedDiagnosis();
    for (const [label, llm, provider] of [
      ['slow', [new DelayedProvider('deepseek', 20_000)], 'deepseek'],
      ['fallback', [new DelayedProvider('deepseek', 30_000), new DelayedProvider('qwen', 20_000)], 'qwen'],
    ] as const) {
      const { deps } = diagnosisDeps(env, { quota: allowAllQuota(), clock: () => new Date(), llm: staticLlm([...llm]) });
      const t0 = Date.now();
      const r = await startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
      await runDiagnosis(deps, { tenantId: env.tenantId, runId: r.runId });
      const ms = Date.now() - t0;
      console.log(`diagnosis.timing ${label} ${ms}ms`);
      expect(await getRun(env.deps.db, tenantScope(env.tenantId), r.runId)).toMatchObject({ status: 'DONE', generator: 'LLM', provider });
      expect(ms).toBeLessThanOrEqual(60_000);
    }
  }, 180_000);
});
