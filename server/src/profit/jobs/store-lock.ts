import { tryLock, type Lock } from '../../shared/lock.js';
import type { Redis } from '../../shared/redis.js';

/** 利润任务按店铺串行（005 research R7）：同一店铺同一时间只有一个利润任务在写 */
export const PROFIT_LOCK_TTL_MS = 10 * 60 * 1000;

export function profitLockKey(storeId: string): string {
  return `lock:profit:${storeId}`;
}

export function lockStore(redis: Redis, storeId: string): Promise<Lock | null> {
  return tryLock(redis, profitLockKey(storeId), PROFIT_LOCK_TTL_MS);
}
