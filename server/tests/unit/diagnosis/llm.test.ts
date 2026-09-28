import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatibleProvider } from '../../../src/diagnosis/llm/openai-compatible.js';
import { LlmError } from '../../../src/diagnosis/llm/provider.js';
import { loadDiagnosisPushConfig } from '../../../src/shared/config/diagnosis-push.js';
import { setLogSink } from '../../../src/shared/log.js';
import { UrlGuardError } from '../../../src/admin-config/url-guard.js';

const req = { system: 'SYSTEM-SECRET-TEXT', user: 'USER-SECRET-TEXT', jsonSchema: {}, timeoutMs: 200 };
const provider = (f: typeof fetch) => new OpenAiCompatibleProvider({ name: 'deepseek', baseUrl: 'https://llm.example.com/v1/', model: 'm', apiKey: 'sk-test', fetchImpl: f });
let restoreLog: (() => void) | null = null;
afterEach(() => restoreLog?.());

describe('模型接入（007 T015）', () => {
  it('200：返回文本和 token 用量；请求带 JSON 输出要求；日志不记录正文', async () => {
    const lines: string[] = [];
    restoreLog = setLogSink((l) => lines.push(l));
    let sent: { url: string; body: Record<string, unknown>; auth: string | null } | null = null;
    const f = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(init.body as string) as Record<string, unknown>, auth: new Headers(init.headers).get('authorization') };
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"ok","issues":[]}' } }], usage: { prompt_tokens: 12, completion_tokens: 5 } }));
    }) as unknown as typeof fetch;
    expect(await provider(f).complete(req)).toEqual({ text: '{"summary":"ok","issues":[]}', usage: { inputTokens: 12, outputTokens: 5 } });
    expect(sent).toMatchObject({ url: 'https://llm.example.com/v1/chat/completions', auth: 'Bearer sk-test', body: { model: 'm', response_format: { type: 'json_object' } } });
    expect(lines.join('\n')).not.toMatch(/SECRET-TEXT|sk-test/);
    expect(lines.join('\n')).toContain('"inputTokens":12');
  });

  it('错误分类：超时 TIMEOUT、429 RATE_LIMIT、500 SERVER、401 CONFIG、网络 NETWORK', async () => {
    const status = (s: number) => (async () => new Response('{}', { status: s })) as unknown as typeof fetch;
    const hang = ((_u: string, init: RequestInit) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as unknown as typeof fetch;
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const code = (f: typeof fetch) => provider(f).complete(req).then(() => 'OK', (e: unknown) => (e instanceof LlmError ? e.code : 'OTHER'));
    expect(await code(hang)).toBe('TIMEOUT');
    expect(await code(status(429))).toBe('RATE_LIMIT');
    expect(await code(status(500))).toBe('SERVER');
    expect(await code(status(401))).toBe('CONFIG');
    expect(await code(down)).toBe('NETWORK');
  });

  it('008 T007：默认出站走 guardedFetch——IP 字面量地址直接拦截；连接层的拦截错误分类为 URL_BLOCKED，提示不含地址', async () => {
    const literal = new OpenAiCompatibleProvider({ name: 'evil', baseUrl: 'https://10.0.0.1/v1', model: 'm', apiKey: 'sk-test' });
    await expect(literal.complete(req)).rejects.toMatchObject({ code: 'URL_BLOCKED', provider: 'evil' });
    const blocked = (async () => {
      throw new UrlGuardError('接口地址解析到了内网或保留地址');
    }) as unknown as typeof fetch;
    const e = await provider(blocked).complete(req).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'URL_BLOCKED' });
    expect(String((e as Error).message)).not.toContain('llm.example.com');
  });
});

describe('007 配置（T001）', () => {
  const providers = JSON.stringify([{ name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKeyEnv: 'DEEPSEEK_API_KEY' }]);
  it('生产环境：必需项缺失或格式不对时报错', () => {
    expect(() => loadDiagnosisPushConfig({ NODE_ENV: 'production' })).toThrow(/LLM_PROVIDERS.*PUSH_SECRET_KEY.*APP_BASE_URL/);
    const ok = { NODE_ENV: 'production', LLM_PROVIDERS: providers, DEEPSEEK_API_KEY: 'k', PUSH_SECRET_KEY: Buffer.alloc(32).toString('base64'), PLATFORM_SECRET_KEY: Buffer.alloc(32, 1).toString('base64'), APP_BASE_URL: 'https://app.example.com/' };
    expect(loadDiagnosisPushConfig(ok)).toMatchObject({ appBaseUrl: 'https://app.example.com', opsWebhook: null, providers: [{ name: 'deepseek', apiKey: 'k' }] });
    expect(() => loadDiagnosisPushConfig({ ...ok, DEEPSEEK_API_KEY: '' })).toThrow(/DEEPSEEK_API_KEY/);
    expect(() => loadDiagnosisPushConfig({ ...ok, APP_BASE_URL: 'http://app.example.com' })).toThrow(/APP_BASE_URL/);
    expect(() => loadDiagnosisPushConfig({ ...ok, OPS_WECOM_WEBHOOK: 'https://evil.com/hook' })).toThrow(/OPS_WECOM_WEBHOOK/);
    expect(() => loadDiagnosisPushConfig({ ...ok, LLM_PROVIDERS: '[]' })).toThrow(/LLM_PROVIDERS/);
    // 008 审查：环境变量里的接口地址与后台保存时同样校验
    for (const baseUrl of ['http://api.deepseek.com/v1', 'https://10.0.0.1/v1', 'https://localhost/v1', 'https://api.deepseek.com:8443/v1'])
      expect(() => loadDiagnosisPushConfig({ ...ok, LLM_PROVIDERS: JSON.stringify([{ name: 'x', baseUrl, model: 'm', apiKeyEnv: 'DEEPSEEK_API_KEY' }]) })).toThrow(/LLM_PROVIDERS/);
    // 008 T001：模型密钥的加密主密钥，生产环境必填且为 32 字节
    expect(() => loadDiagnosisPushConfig({ ...ok, PLATFORM_SECRET_KEY: '' })).toThrow(/PLATFORM_SECRET_KEY/);
    expect(() => loadDiagnosisPushConfig({ ...ok, PLATFORM_SECRET_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/PLATFORM_SECRET_KEY/);
    expect(loadDiagnosisPushConfig(ok).platformSecretKey).toBe(ok.PLATFORM_SECRET_KEY);
  });
  it('008：开发环境缺省时使用开发密钥，且与推送的开发密钥不同', () => {
    const c = loadDiagnosisPushConfig({ NODE_ENV: 'development' });
    expect(Buffer.from(c.platformSecretKey, 'base64')).toHaveLength(32);
    expect(c.platformSecretKey).not.toBe(c.pushSecretKey);
  });
  it('开发环境：空值用默认值，缺密钥的模型被跳过', () => {
    expect(loadDiagnosisPushConfig({ NODE_ENV: 'development', LLM_PROVIDERS: providers, PUSH_SECRET_KEY: '', APP_BASE_URL: '' })).toMatchObject({ providers: [], appBaseUrl: 'http://localhost:3000' });
  });
});
