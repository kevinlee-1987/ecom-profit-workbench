import type { LlmProvider, LlmSource } from '../diagnosis/llm/provider.js';
import { alert } from '../shared/alert.js';
import type { Db } from '../shared/db.js';
import type { Redis } from '../shared/redis.js';
import { SecretBox } from '../shared/secret-box.js';
import { defaultProviderFactory, type ProviderFactory } from './deps.js';

/**
 * 体检的模型来源（008 research R1、R2）：
 * - PlatformConfig('llm') 不存在：运营方从未在后台保存过，使用环境变量配置的模型（007 原有行为）
 * - 存在：只用后台配置中启用的模型，按 position 排序；全部停用或删除时为空列表（体检改用模板报告），不退回环境变量
 * - 某个模型的密钥无法解密：跳过它并告警 LLM_KEY_UNREADABLE，其他模型照常
 * 每次体检开始时 load() 一次，不缓存，web 与 worker 天然一致。
 */
export class PlatformLlmSource implements LlmSource {
  private readonly box: SecretBox;

  constructor(
    private readonly o: {
      db: Db;
      redis: Redis;
      secretKey: string;
      envProviders: readonly LlmProvider[];
      factory?: ProviderFactory;
    },
  ) {
    this.box = new SecretBox(o.secretKey);
  }

  async load(): Promise<LlmProvider[]> {
    const configured = await this.o.db.platformConfig.findUnique({ where: { key: 'llm' }, select: { key: true } });
    if (!configured) return [...this.o.envProviders];
    const rows = await this.o.db.llmProvider.findMany({ where: { enabled: true }, orderBy: { position: 'asc' } });
    const make = this.o.factory ?? defaultProviderFactory;
    const out: LlmProvider[] = [];
    for (const r of rows) {
      let apiKey: string;
      try {
        apiKey = this.box.open(Buffer.from(r.apiKeyEnc, 'base64'));
      } catch {
        await alert(this.o.redis, { code: 'LLM_KEY_UNREADABLE', details: { provider: r.name } });
        continue;
      }
      out.push(make({ name: r.name, baseUrl: r.baseUrl, model: r.model, apiKey }));
    }
    return out;
  }
}
