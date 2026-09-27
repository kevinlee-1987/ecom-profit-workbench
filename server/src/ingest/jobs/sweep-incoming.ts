import { rm } from 'node:fs/promises';
import type { Incoming } from '../../shared/incoming.js';
import { safeLog } from '../core/safe-log.js';

/** 每小时删除超过 24 小时的 incoming 残留文件（003 research R2、T026） */
export async function sweepIncoming(incoming: Incoming, now: Date = new Date()): Promise<number> {
  const stale = await incoming.listOlderThan(24, now);
  for (const p of stale) await rm(p, { force: true });
  if (stale.length > 0) safeLog('info', 'ingest.sweep-incoming', { count: stale.length });
  return stale.length;
}
