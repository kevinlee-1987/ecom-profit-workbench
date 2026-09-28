import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createProvider, reorderProviders, updateProvider } from '../../../src/admin-config/llm-providers.service.js';
import { PlatformLlmSource } from '../../../src/admin-config/llm-source.js';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { FakeLlmProvider } from '../../../src/diagnosis/llm/fake.js';
import type { LlmProvider, LlmRequest } from '../../../src/diagnosis/llm/provider.js';
import { getRun } from '../../../src/diagnosis/repo/run.repo.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import { setLogSink } from '../../../src/shared/log.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { adminDeps, KEY_A, KEY_B, OP, recordingFactory, resetLlmConfig, SECRET } from '../../fixtures/admin-config/helpers.js';
import { allowAllQuota, diagnosisDeps, goodAnswer, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

beforeEach(resetLlmConfig);
afterAll(async () => {
  await resetLlmConfig();
  await closeShared();
});

const cfg = (name: string, apiKey: string, over: Record<string, unknown> = {}) => ({ name, baseUrl: `https://${name.toLowerCase()}.example.com/v1`, model: 'm', apiKey, enabled: true, reason: '测试', ...over });

/** 008 T010：模型来源——后台配置优先、环境变量兜底；解密失败跳过并告警；体检开始时加载一次 */
describe('PlatformLlmSource（008 US1）', () => {
  it('没有后台配置时用环境变量；有配置时只取启用项、按顺序、密钥解密后交给工厂；全部停用时为空（不退回环境变量）', async () => {
    const d = adminDeps();
    const env = new FakeLlmProvider('from-env', [goodAnswer]);
    const rec = recordingFactory((c) => new FakeLlmProvider(c.name, [goodAnswer]));
    const source = new PlatformLlmSource({ db: d.db, redis: d.redis, secretKey: SECRET, envProviders: [env], factory: rec.factory });
    expect((await source.load()).map((p) => p.name)).toEqual(['from-env']);

    const m1 = await createProvider(d, OP, { ...cfg('M1', KEY_A), expectedVersion: 0 });
    const m2 = await createProvider(d, OP, { ...cfg('M2', KEY_B), expectedVersion: 1 });
    await createProvider(d, OP, { ...cfg('M3', KEY_A, { enabled: false }), expectedVersion: 2 });
    expect((await source.load()).map((p) => p.name)).toEqual(['M1', 'M2']);
    expect(rec.configs.slice(-2)).toEqual([
      { name: 'M1', baseUrl: 'https://m1.example.com/v1', model: 'm', apiKey: KEY_A },
      { name: 'M2', baseUrl: 'https://m2.example.com/v1', model: 'm', apiKey: KEY_B },
    ]);

    await reorderProviders(d, OP, { ids: [m2.item.id, m1.item.id, (await d.db.llmProvider.findFirstOrThrow({ where: { name: 'M3' } })).id], expectedVersion: 3, reason: '换默认' });
    expect((await source.load()).map((p) => p.name)).toEqual(['M2', 'M1']);
    await updateProvider(d, OP, m1.item.id, { enabled: false, expectedVersion: 4, reason: '停用' });
    await updateProvider(d, OP, m2.item.id, { enabled: false, expectedVersion: 5, reason: '停用', confirmNoProvider: true });
    expect(await source.load()).toEqual([]);
  });

  it('某个模型的密文被篡改：跳过它并告警 LLM_KEY_UNREADABLE（不含密钥），其他模型照常', async () => {
    const d = adminDeps();
    const lines: string[] = [];
    const restore = setLogSink((l) => lines.push(l));
    try {
      await createProvider(d, OP, { ...cfg('Broken', KEY_A), expectedVersion: 0 });
      await createProvider(d, OP, { ...cfg('Good', KEY_B), expectedVersion: 1 });
      await d.db.llmProvider.updateMany({ where: { name: 'Broken' }, data: { apiKeyEnc: Buffer.alloc(40, 1).toString('base64') } });
      const source = new PlatformLlmSource({ db: d.db, redis: d.redis, secretKey: SECRET, envProviders: [], factory: (c) => new FakeLlmProvider(c.name, [goodAnswer]) });
      expect((await source.load()).map((p) => p.name)).toEqual(['Good']);
      expect(lines.join('\n')).toContain('LLM_KEY_UNREADABLE');
      expect(lines.join('\n')).not.toContain(KEY_A);
    } finally {
      restore();
    }
  });

  it('体检按开始时加载的配置调用模型：保存后下一次体检用新模型；体检进行中修改配置不影响本次', async () => {
    const d = adminDeps();
    const env = await seedDiagnosis();
    const scope = tenantScope(env.tenantId);
    const m1 = await createProvider(d, OP, { ...cfg('M1', KEY_A), expectedVersion: 0 });
    const m2 = await createProvider(d, OP, { ...cfg('M2', KEY_B), expectedVersion: 1 });

    /** M1 在被调用时把自己停用（模拟体检进行中运营方修改配置），然后正常返回 */
    class ChangingProvider implements LlmProvider {
      constructor(readonly name: string) {}
      async complete(req: LlmRequest) {
        if (this.name === 'M1') await updateProvider(d, OP, m1.item.id, { enabled: false, expectedVersion: 2, reason: '体检中停用' });
        return { text: goodAnswer(req), usage: { inputTokens: 0, outputTokens: 0 } };
      }
    }
    const source = new PlatformLlmSource({ db: d.db, redis: d.redis, secretKey: SECRET, envProviders: [], factory: (c) => new ChangingProvider(c.name) });
    const { deps } = diagnosisDeps(env, { quota: allowAllQuota(), llm: source });

    const first = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await runDiagnosis(deps, { tenantId: env.tenantId, runId: first.runId });
    expect(await getRun(d.db, scope, first.runId)).toMatchObject({ status: 'DONE', generator: 'LLM', provider: 'M1' });

    const second = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await runDiagnosis(deps, { tenantId: env.tenantId, runId: second.runId });
    expect(await getRun(d.db, scope, second.runId)).toMatchObject({ status: 'DONE', generator: 'LLM', provider: 'M2' });
    expect(m2.item.name).toBe('M2');
  });
});
