import { OpenAiCompatibleProvider } from '../diagnosis/llm/openai-compatible.js';
import type { LlmProvider } from '../diagnosis/llm/provider.js';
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
  try {
    const list = JSON.parse(env['LLM_PROVIDERS'] ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((p: unknown) => {
      if (typeof p !== 'object' || p === null) return [];
      const o = p as Record<string, unknown>;
      if (typeof o['name'] !== 'string' || typeof o['baseUrl'] !== 'string' || typeof o['model'] !== 'string') return [];
      const keyEnv = typeof o['apiKeyEnv'] === 'string' ? o['apiKeyEnv'] : '';
      return [{ name: o['name'], baseUrl: o['baseUrl'], model: o['model'], hasKey: !!(keyEnv && env[keyEnv]) }];
    });
  } catch {
    return [];
  }
}
