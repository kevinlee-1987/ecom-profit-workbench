import { guardedFetch, UrlGuardError, type GuardedFetchInit } from '../../admin-config/url-guard.js';
import { log } from '../../shared/log.js';
import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './provider.js';

/**
 * OpenAI 兼容接口（DeepSeek、通义千问兼容模式都支持，research R5）：POST {baseUrl}/chat/completions，要求 JSON 输出。
 * 默认经 guardedFetch 出站（只许公网 https 域名、连接时校验 IP，008 research R4），不引入 SDK；日志只记录 provider、耗时、token 用量，不记录请求和响应正文。
 */
export interface OpenAiCompatibleConfig {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 测试注入；默认 guardedFetch */
  fetchImpl?: (url: string, init: GuardedFetchInit) => Promise<Response>;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;

  constructor(private readonly cfg: OpenAiCompatibleConfig) {
    this.name = cfg.name;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const f = this.cfg.fetchImpl ?? guardedFetch;
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    let res: Response;
    try {
      res = await f(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.cfg.model,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
          response_format: { type: 'json_object' },
          temperature: 0.3,
        }),
        signal: ctrl.signal,
      });
    } catch (e) {
      if (e instanceof UrlGuardError) throw new LlmError('URL_BLOCKED', this.name, `${this.name} 的接口地址被拦截（必须是公网 https 域名）`);
      const aborted = ctrl.signal.aborted || (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError'));
      throw new LlmError(aborted ? 'TIMEOUT' : 'NETWORK', this.name, aborted ? `${this.name} 超时` : `${this.name} 连接失败`);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 429) throw new LlmError('RATE_LIMIT', this.name, `${this.name} 限流`);
    if (res.status >= 500) throw new LlmError('SERVER', this.name, `${this.name} 服务端错误 ${res.status}`);
    if (!res.ok) throw new LlmError('CONFIG', this.name, `${this.name} 请求被拒绝 ${res.status}（检查密钥、模型名和端点）`);
    const body = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } } | null;
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new LlmError('BAD_RESPONSE', this.name, `${this.name} 返回格式不正确`);
    const usage = { inputTokens: body?.usage?.prompt_tokens ?? 0, outputTokens: body?.usage?.completion_tokens ?? 0 };
    log('info', 'diagnosis.llm', { provider: this.name, ms: Date.now() - started, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
    return { text, usage };
  }
}
