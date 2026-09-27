import { randomUUID } from 'node:crypto';
import type { Redis } from './redis.js';

/** 只有持有者才能释放锁：比较 token 后再删除，避免误删别人重新拿到的锁 */
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface Lock {
  key: string;
  release(): Promise<void>;
}

/** 用 Redis `SET key token NX PX ttl` 加锁；拿不到时返回 null */
export async function tryLock(redis: Redis, key: string, ttlMs: number): Promise<Lock | null> {
  const token = randomUUID();
  const ok = await redis.set(key, token, 'PX', ttlMs, 'NX');
  if (ok !== 'OK') return null;
  return {
    key,
    release: async () => {
      await redis.eval(RELEASE, 1, key, token);
    },
  };
}

/** 拿不到锁时的延迟重试时间：5–30 秒之间随机（005 research R7），避免同时重试 */
export function lockRetryDelayMs(random: () => number = Math.random): number {
  return 5_000 + Math.floor(random() * 25_000);
}
