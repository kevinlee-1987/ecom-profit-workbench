import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createProvider, listProviders, removeProvider, testConnection, updateProvider } from '../../../src/admin-config/llm-providers.service.js';
import { PlatformLlmSource } from '../../../src/admin-config/llm-source.js';
import { LlmError, type LlmProvider } from '../../../src/diagnosis/llm/provider.js';
import { setLogSink } from '../../../src/shared/log.js';
import { closeShared } from '../auth/helpers.js';
import { adminDeps, KEY_A, KEY_B, OP, resetLlmConfig, SECRET } from '../../fixtures/admin-config/helpers.js';

beforeEach(resetLlmConfig);
afterAll(async () => {
  await resetLlmConfig();
  await closeShared();
});

/** 008 T012、SC-003：密钥明文与密文不出现在任何响应、日志、告警和审计中 */
describe('模型密钥零泄露（008 SC-003）', () => {
  it('新增、修改、测试连接（成功与失败）、解密失败、删除的全过程', async () => {
    const lines: string[] = [];
    const restore = setLogSink((l) => lines.push(l));
    const responses: unknown[] = [];
    let fail = false;
    const factory = (c: { name: string; baseUrl: string; model: string; apiKey: string }): LlmProvider => ({
      name: c.name,
      async complete() {
        // 故意把密钥放进错误信息：提示层必须不透传
        if (fail) throw new LlmError('CONFIG', c.name, `rejected key=${c.apiKey}`);
        return { text: '{"ok":true}', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    });
    const d = adminDeps({ providerFactory: factory });
    try {
      const a = await createProvider(d, OP, { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: KEY_A, enabled: true, expectedVersion: 0, reason: '接入' });
      responses.push(a);
      responses.push(await updateProvider(d, OP, a.item.id, { apiKey: KEY_B, expectedVersion: 1, reason: '轮换' }));
      responses.push(await testConnection(d, OP, { id: a.item.id }));
      fail = true;
      responses.push(await testConnection(d, OP, { id: a.item.id }));
      responses.push(await testConnection(d, OP, { draft: { baseUrl: 'https://api.deepseek.com/v1', model: 'm', apiKey: KEY_A } }));
      responses.push(await listProviders(d));
      const b = await createProvider(d, OP, { name: 'Broken', baseUrl: 'https://b.example.com/v1', model: 'm', apiKey: KEY_A, enabled: true, expectedVersion: 2, reason: '接入' });
      await d.db.llmProvider.updateMany({ where: { id: b.item.id }, data: { apiKeyEnc: Buffer.alloc(40, 2).toString('base64') } });
      await new PlatformLlmSource({ db: d.db, redis: d.redis, secretKey: SECRET, envProviders: [], factory }).load();
      responses.push(await removeProvider(d, OP, b.item.id, { expectedVersion: 3, reason: '下线' }));
      const encs = (await d.db.llmProvider.findMany()).map((r) => r.apiKeyEnc);
      const audits = await d.db.auditLog.findMany({ where: { actorId: OP } });

      const haystack = [JSON.stringify(responses), lines.join('\n'), JSON.stringify(audits)].join('\n');
      expect(haystack).not.toContain(KEY_A);
      expect(haystack).not.toContain(KEY_B);
      for (const enc of encs) expect(haystack).not.toContain(enc);
      expect(lines.join('\n')).toContain('LLM_KEY_UNREADABLE');
      await d.db.auditLog.deleteMany({ where: { actorId: OP } });
    } finally {
      restore();
    }
  });
});
