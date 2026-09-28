/**
 * 大模型接入（007 T015、contracts/llm.md 第 1 节）：可插拔，按配置顺序为默认 → 备用。
 * 错误分类决定是否换下一个 provider：TIMEOUT、RATE_LIMIT、SERVER、NETWORK 换下一个；CONFIG（4xx，除 429）告警后也换下一个。
 */
export interface LlmRequest {
  system: string;
  user: string;
  jsonSchema: object;
  timeoutMs: number;
}

export interface LlmResponse {
  text: string;
  usage: { inputTokens: number; outputTokens: number };
}

export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/**
 * 模型来源（008 research R2）：每次体检开始时 load() 一次，本次体检沿用这份列表（按顺序为默认 → 备用）。
 * 生产用 admin-config 的 PlatformLlmSource（运营后台配置优先，未配置时用环境变量）；测试用 staticLlm。
 */
export interface LlmSource {
  load(): Promise<LlmProvider[]>;
}

export const staticLlm = (list: readonly LlmProvider[]): LlmSource => ({ load: async () => [...list] });

/** URL_BLOCKED：接口地址不是公网 https 域名，或解析到内网 / 保留地址（008 research R4），换下一个并告警 */
export type LlmErrorCode = 'TIMEOUT' | 'RATE_LIMIT' | 'SERVER' | 'CONFIG' | 'NETWORK' | 'BAD_RESPONSE' | 'URL_BLOCKED';

export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    readonly provider: string,
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}
