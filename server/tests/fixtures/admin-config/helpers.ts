import { alertKey } from '../../../src/shared/alert.js';
import type { AdminConfigDeps } from '../../../src/admin-config/deps.js';
import type { LlmProvider } from '../../../src/diagnosis/llm/provider.js';
import { sharedClients } from '../../integration/ingest/helpers.js';

/**
 * 008 测试夹具：模型配置表是平台级（全局）的，集成测试逐个文件串行执行（fileParallelism: false），
 * 每个用例开始前清空模型配置，保证互不影响（research R11）。
 */
export const OP = 'op-test-008';
/** 显眼的测试密钥：泄露扫描按字面量搜索 */
export const KEY_A = 'sk-008-LEAKCHECK-aaaa-1234567890';
export const KEY_B = 'sk-008-LEAKCHECK-bbbb-0987654321';
/** 与开发环境默认值相同的主密钥 */
export const SECRET = Buffer.alloc(32, 8).toString('base64');

export function adminDeps(over: Partial<AdminConfigDeps> = {}): AdminConfigDeps {
  const { db, redis } = sharedClients();
  return { db, redis, secretKey: SECRET, envSummary: [{ name: 'deepseek-env', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasKey: true }], ...over };
}

export async function resetLlmConfig(): Promise<void> {
  const { db, redis } = sharedClients();
  await db.llmProvider.deleteMany({});
  await db.platformConfig.deleteMany({ where: { key: 'llm' } });
  await db.auditLog.deleteMany({ where: { actorId: { startsWith: OP } } });
  const keys = await redis.keys(`rate:llm-test:${OP}:*`);
  if (keys.length > 0) await redis.del(...keys);
  for (const code of ['LLM_KEY_UNREADABLE', 'LLM_URL_BLOCKED', 'LLM_CONFIG_ERROR']) {
    const key = alertKey({ code });
    await redis.del(key, `alert-meta:${key}`, `alert-count:${key}`);
  }
}

/** 记录收到的配置和请求的假模型工厂 */
export function recordingFactory(make: (cfg: { name: string; baseUrl: string; model: string; apiKey: string }) => LlmProvider) {
  const configs: Array<{ name: string; baseUrl: string; model: string; apiKey: string }> = [];
  return {
    configs,
    factory: (cfg: { name: string; baseUrl: string; model: string; apiKey: string }) => {
      configs.push(cfg);
      return make(cfg);
    },
  };
}
