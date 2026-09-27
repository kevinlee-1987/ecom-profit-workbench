import { Redis } from 'ioredis';

/**
 * Redis 连接。BullMQ 的 Worker 要求 maxRetriesPerRequest = null，否则断线时 worker 可能失效（BullMQ 文档）。
 */
export function createRedis(url: string = process.env.REDIS_URL ?? ''): Redis {
  if (!url) throw new Error('缺少 REDIS_URL');
  return new Redis(url, { maxRetriesPerRequest: null });
}

export type { Redis };
