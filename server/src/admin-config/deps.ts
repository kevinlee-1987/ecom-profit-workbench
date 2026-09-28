import { OpenAiCompatibleProvider } from '../diagnosis/llm/openai-compatible.js';
import type { LlmProvider } from '../diagnosis/llm/provider.js';
import { parseEnvProviders } from '../shared/config/diagnosis-push.js';
import type { Db } from '../shared/db.js';
import type { Redis } from '../shared/redis.js';

/** 008 运营后台配置的依赖（web 与 worker 共用同一套组装方式） */
export interface ProviderConfig {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export type ProviderFactory = (cfg: ProviderConfig) => LlmProvider;

/** 部署配置（环境变量）中的模型摘要：只有名称、地址、模型名和是否配了密钥，不含密钥 */
export interface EnvProviderSummary {
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface AdminConfigDeps {
  db: Db;
  redis: Redis;
  /** PLATFORM_SECRET_KEY（base64 的 32 字节） */
  secretKey: string;
  envSummary: EnvProviderSummary[];
  /** 测试注入；默认 OpenAI 兼容接口（经 guardedFetch 出站） */
  providerFactory?: ProviderFactory;
}

export const defaultProviderFactory: ProviderFactory = (cfg) => new OpenAiCompatibleProvider(cfg);

/** 从 LLM_PROVIDERS 读出摘要；格式不对时返回空列表（启动时的配置校验会另外报错） */
export function envProviderSummary(env: NodeJS.ProcessEnv = process.env): EnvProviderSummary[] {
  const raw = env['LLM_PROVIDERS'];
  if (!raw) return [];
  try {
    return parseEnvProviders(raw).map((p) => ({ name: p.name, baseUrl: p.baseUrl, model: p.model, hasKey: !!env[p.apiKeyEnv] }));
  } catch {
    return [];
  }
}
