import { z } from 'zod';
import { parseProviderUrl } from '../../admin-config/url-guard.js';
import { OpenAiCompatibleProvider } from '../../diagnosis/llm/openai-compatible.js';
import type { LlmProvider } from '../../diagnosis/llm/provider.js';
import { parseWebhookUrl } from '../../push/webhook.js';

/**
 * 007 的配置（T001）：启动时用 zod 校验，生产环境缺少必需项时启动失败。
 * - LLM_PROVIDERS：JSON 数组，按顺序为默认 → 备用；每项 {name, baseUrl, model, apiKeyEnv}；生产环境对应的 apiKey 环境变量必须存在；
 *   接口地址与运营后台保存时同一套校验（公网 https 域名，008 审查）
 * - PUSH_SECRET_KEY：base64 编码的 32 字节（Webhook 加密，与手机号密钥分开）
 * - PLATFORM_SECRET_KEY：base64 编码的 32 字节（008 运营后台保存的模型密钥加密，与其他密钥分开）
 * - APP_BASE_URL：推送消息里的链接前缀，https（开发环境允许 http://localhost）
 * - OPS_WECOM_WEBHOOK：运营群机器人地址，可以为空（为空时运营告警只写日志）
 */
const providerSchema = z.object({ name: z.string().min(1), baseUrl: z.string().url(), model: z.string().min(1), apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/) });

export type EnvProvider = z.infer<typeof providerSchema>;

/** 解析 LLM_PROVIDERS（启动校验与运营后台的「部署配置」摘要共用）；格式或地址不合法时抛错 */
export function parseEnvProviders(raw: string): EnvProvider[] {
  return z
    .array(providerSchema)
    .min(1)
    .parse(JSON.parse(raw))
    .map((p) => ({ ...p, baseUrl: parseProviderUrl(p.baseUrl) }));
}

export interface DiagnosisPushConfig {
  providers: Array<EnvProvider & { apiKey: string }>;
  pushSecretKey: string;
  platformSecretKey: string;
  appBaseUrl: string;
  opsWebhook: string | null;
}

/** 开发和测试用的固定密钥（生产环境禁止使用） */
const DEV_PUSH_KEY = Buffer.alloc(32, 9).toString('base64');
const DEV_PLATFORM_KEY = Buffer.alloc(32, 8).toString('base64');

export function loadDiagnosisPushConfig(env: NodeJS.ProcessEnv = process.env): DiagnosisPushConfig {
  const production = env['NODE_ENV'] === 'production';
  const problems: string[] = [];

  let providers: DiagnosisPushConfig['providers'] = [];
  const raw = env['LLM_PROVIDERS'];
  if (raw) {
    try {
      const list = parseEnvProviders(raw);
      // 非生产环境缺密钥时跳过这个模型（体检会退回模板报告）；生产环境必须齐全
      providers = list.flatMap((p) => {
        const apiKey = env[p.apiKeyEnv];
        if (!apiKey && production) problems.push(`${p.apiKeyEnv}（${p.name} 的密钥）`);
        return apiKey ? [{ ...p, apiKey }] : [];
      });
    } catch {
      problems.push('LLM_PROVIDERS（至少 1 项的 JSON 数组，每项 {name, baseUrl, model, apiKeyEnv}；baseUrl 须为公网 https 域名）');
    }
  } else if (production) problems.push('LLM_PROVIDERS');

  const key = env['PUSH_SECRET_KEY'] || (production ? '' : DEV_PUSH_KEY);
  if (Buffer.from(key, 'base64').length !== 32) problems.push('PUSH_SECRET_KEY（base64 编码的 32 字节）');
  const platformKey = env['PLATFORM_SECRET_KEY'] || (production ? '' : DEV_PLATFORM_KEY);
  if (Buffer.from(platformKey, 'base64').length !== 32) problems.push('PLATFORM_SECRET_KEY（base64 编码的 32 字节）');

  const appBaseUrl = (env['APP_BASE_URL'] || (production ? '' : 'http://localhost:3000')).replace(/\/$/, '');
  if (!/^https:\/\//.test(appBaseUrl) && !(!production && /^http:\/\/localhost(:\d+)?$/.test(appBaseUrl))) problems.push('APP_BASE_URL（https 地址）');

  const ops = env['OPS_WECOM_WEBHOOK']?.trim() || null;
  if (ops && !parseWebhookUrl(ops)) problems.push('OPS_WECOM_WEBHOOK（企业微信群机器人地址）');

  if (problems.length > 0) throw new Error(`007 配置不完整或不正确：${problems.join('、')}`);
  return { providers, pushSecretKey: key, platformSecretKey: platformKey, appBaseUrl, opsWebhook: ops };
}

export function createLlmProviders(cfg: DiagnosisPushConfig): LlmProvider[] {
  return cfg.providers.map((p) => new OpenAiCompatibleProvider({ name: p.name, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey }));
}
