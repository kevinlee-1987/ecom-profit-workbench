import { updateSession } from '../storage/local';
import type { JobPurpose, StoreLockEntry } from '../storage/types';

/**
 * 店铺锁（002 FR-015、research R7）：同一店铺同一时刻只有一轮同步。存在 chrome.storage.session，浏览器重启后自动清空。
 * 超过 3 小时仍未释放的锁视为残留（例如 Service Worker 在释放前被回收且之后没再运行），可以被覆盖。
 */
export const LOCK_STALE_MS = 3 * 3_600_000;

/** 拿锁：成功返回 null；已被别的轮次持有时返回持有者 */
export async function acquireStoreLock(storeId: string, roundId: string, purpose: JobPurpose, now: Date = new Date()): Promise<StoreLockEntry | null> {
  let holder: StoreLockEntry | null = null;
  await updateSession('locks', (locks) => {
    const cur = locks[storeId];
    if (cur && cur.roundId !== roundId && now.getTime() - new Date(cur.acquiredAt).getTime() < LOCK_STALE_MS) {
      holder = cur;
      return locks;
    }
    return { ...locks, [storeId]: { roundId, acquiredAt: now.toISOString(), purpose } };
  });
  return holder;
}

export async function releaseStoreLock(storeId: string, roundId: string): Promise<void> {
  await updateSession('locks', (locks) => {
    if (locks[storeId]?.roundId !== roundId) return locks;
    const { [storeId]: _removed, ...rest } = locks;
    return rest;
  });
}
