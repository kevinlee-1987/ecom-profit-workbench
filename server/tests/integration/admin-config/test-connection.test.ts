import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createProvider, testConnection } from '../../../src/admin-config/llm-providers.service.js';
import { LlmError, type LlmErrorCode, type LlmProvider, type LlmRequest } from '../../../src/diagnosis/llm/provider.js';
import { closeShared } from '../auth/helpers.js';
import { adminDeps, KEY_A, KEY_B, OP, resetLlmConfig } from '../../fixtures/admin-config/helpers.js';

beforeEach(resetLlmConfig);
afterAll(async () => {
  await resetLlmConfig();
  await closeShared();
});

/** 按名称决定行为的假模型：记录收到的配置与请求 */
function scripted(outcomes: Record<string, LlmErrorCode | 'OK'>) {
  const seen: Array<{ cfg: { name: string; baseUrl: string; model: string; apiKey: string }; req: LlmRequest }> = [];
  const factory = (cfg: { name: string; baseUrl: string; model: string; apiKey: string }): LlmProvider => ({
    name: cfg.name,
    async complete(req) {
      seen.push({ cfg, req });
      const o = outcomes[cfg.model] ?? 'OK';
      if (o !== 'OK') throw new LlmError(o, cfg.name, `${cfg.name} ${o} ${cfg.baseUrl}`);
      return { text: '{"ok":true}', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  return { seen, factory };
}

/** 008 T011：测试连接（research R5） */
describe('测试连接（008 US1）', () => {
  it('已保存的模型用库里的密钥；草稿带 id 且不填密钥时用原密钥；发送固定测试内容；返回耗时', async () => {
    const s = scripted({});
    const d = adminDeps({ providerFactory: s.factory });
    const a = await createProvider(d, OP, { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: KEY_A, enabled: true, expectedVersion: 0, reason: '接入' });
    const saved = await testConnection(d, OP, { id: a.item.id });
    expect(saved).toMatchObject({ ok: true });
    expect(saved.ms).toBeGreaterThanOrEqual(0);
    expect(s.seen[0]?.cfg).toEqual({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: KEY_A });
    expect(s.seen[0]?.req).toMatchObject({ system: '你是连接测试。', user: '请只回复 JSON：{"ok":true}', timeoutMs: 25_000 });

    // 地址不变、只改模型名：可以沿用已保存的密钥
    await testConnection(d, OP, { draft: { id: a.item.id, baseUrl: 'https://api.deepseek.com/v1/', model: 'deepseek-reasoner' } });
    expect(s.seen[1]?.cfg).toMatchObject({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', apiKey: KEY_A });
    await testConnection(d, OP, { draft: { id: a.item.id, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: KEY_B } });
    expect(s.seen[2]?.cfg.apiKey).toBe(KEY_B);

    await expect(testConnection(d, OP, { draft: { baseUrl: 'https://api.deepseek.com/v1', model: 'm' } })).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    // 安全审查：改了地址却沿用已保存的密钥 → 拒绝，防止把密钥发到别的地址
    const before = s.seen.length;
    await expect(testConnection(d, OP, { draft: { id: a.item.id, baseUrl: 'https://attacker.example.com/v1', model: 'x' } })).rejects.toMatchObject({ status: 400, code: 'KEY_REQUIRED' });
    expect(s.seen).toHaveLength(before);
    await expect(testConnection(d, OP, { draft: { baseUrl: 'https://10.0.0.1/v1', model: 'm', apiKey: KEY_A } })).rejects.toMatchObject({ status: 400, code: 'URL_NOT_ALLOWED' });
    await expect(testConnection(d, OP, { id: 'no-such-id' })).rejects.toMatchObject({ status: 404 });

    // 每次测试都写 platform.llm.test 审计：只记主机名和结果，不记密钥
    const logs = await d.db.auditLog.findMany({ where: { actorId: OP, action: 'platform.llm.test' }, orderBy: { at: 'asc' } });
    expect(logs.length).toBe(3);
    expect(logs[0]).toMatchObject({ tenantId: null, targetType: 'LlmProvider', targetId: a.item.id, after: { host: 'api.deepseek.com', ok: true } });
    expect(JSON.stringify(logs)).not.toMatch(/LEAKCHECK/);
  });

  it('各类错误映射为中文提示，提示中不含地址和密钥', async () => {
    const codes: LlmErrorCode[] = ['CONFIG', 'TIMEOUT', 'NETWORK', 'RATE_LIMIT', 'SERVER', 'BAD_RESPONSE', 'URL_BLOCKED'];
    const s = scripted(Object.fromEntries(codes.map((c) => [c, c])));
    const d = adminDeps({ providerFactory: s.factory });
    const expected: Record<LlmErrorCode, string> = {
      CONFIG: '请求被拒绝，请检查密钥和模型名',
      TIMEOUT: '超时（25 秒内没有响应）',
      NETWORK: '无法连接到接口地址',
      RATE_LIMIT: '模型服务限流，请稍后再试',
      SERVER: '模型服务出错',
      BAD_RESPONSE: '返回格式不符合要求（需要兼容 OpenAI 的对话接口并支持 JSON 输出）',
      URL_BLOCKED: '接口地址解析到了内网或保留地址，已拒绝',
    };
    for (const c of codes) {
      const r = await testConnection(d, OP, { draft: { baseUrl: 'https://secret-host.example.com/v1', model: c, apiKey: KEY_A } });
      expect({ c, ok: r.ok, error: r.error }).toEqual({ c, ok: false, error: expected[c] });
      expect(JSON.stringify(r)).not.toMatch(/secret-host|LEAKCHECK/);
    }
  });

  it('每位运营方每分钟最多 10 次，第 11 次 429', async () => {
    const d = adminDeps({ providerFactory: scripted({}).factory });
    const draft = { draft: { baseUrl: 'https://api.deepseek.com/v1', model: 'm', apiKey: KEY_A } };
    for (let i = 0; i < 10; i++) await testConnection(d, OP, draft);
    await expect(testConnection(d, OP, draft)).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    // 另一位运营方不受影响
    expect((await testConnection(d, `${OP}-2`, draft)).ok).toBe(true);
    await d.redis.del(...(await d.redis.keys(`rate:llm-test:${OP}-2:*`)));
  });
});
