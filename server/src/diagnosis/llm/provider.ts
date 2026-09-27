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

export type LlmErrorCode = 'TIMEOUT' | 'RATE_LIMIT' | 'SERVER' | 'CONFIG' | 'NETWORK' | 'BAD_RESPONSE';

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
