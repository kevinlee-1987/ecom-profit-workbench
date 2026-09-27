import { registerStub } from '../../shared/stubs.js';
import { LlmError, type LlmErrorCode, type LlmProvider, type LlmRequest, type LlmResponse } from './provider.js';

/**
 * 测试替身（007 T015）：按脚本依次返回给定文本、抛出给定错误，或等待一段时间后再返回；记录收到的全部请求。
 * 生产环境启动检查会拒绝（assertNoStubsInProduction）。
 */
export type FakeStep = string | { error: LlmErrorCode } | { delayMs: number; text: string } | ((req: LlmRequest) => string);

export class FakeLlmProvider implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private i = 0;

  constructor(
    readonly name: string,
    private readonly script: FakeStep[],
  ) {
    registerStub('FakeLlmProvider');
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.requests.push(req);
    const step = this.script[Math.min(this.i++, this.script.length - 1)];
    if (step === undefined) throw new LlmError('SERVER', this.name, '脚本为空');
    if (typeof step === 'function') return { text: step(req), usage: { inputTokens: 0, outputTokens: 0 } };
    if (typeof step === 'string') return { text: step, usage: { inputTokens: 0, outputTokens: 0 } };
    if ('error' in step) throw new LlmError(step.error, this.name, `${this.name} ${step.error}`);
    if (step.delayMs > req.timeoutMs) {
      await new Promise((r) => setTimeout(r, req.timeoutMs));
      throw new LlmError('TIMEOUT', this.name, `${this.name} 超时`);
    }
    await new Promise((r) => setTimeout(r, step.delayMs));
    return { text: step.text, usage: { inputTokens: 0, outputTokens: 0 } };
  }
}
