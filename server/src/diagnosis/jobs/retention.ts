import type { Db } from '../../shared/db.js';
import { log } from '../../shared/log.js';

/**
 * 保留期清理（007 T048、data-model §7）：每天 3:30 删除 13 个月前的 DiagnosisRun、PushMessage、SyncStaleNotice。
 * 系统级任务，按时间跨租户删除，用显式的 raw SQL。
 */
export function retentionCutoff(now: Date): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - 13);
  return d;
}

export async function purgeExpiredDiagnosis(db: Db, now: Date = new Date()): Promise<{ runs: number; messages: number; notices: number }> {
  const cutoff = retentionCutoff(now);
  const runs = await db.$executeRaw`DELETE FROM "DiagnosisRun" WHERE "createdAt" < ${cutoff}`;
  const messages = await db.$executeRaw`DELETE FROM "PushMessage" WHERE "createdAt" < ${cutoff}`;
  const notices = await db.$executeRaw`DELETE FROM "SyncStaleNotice" WHERE "staleSince" < ${cutoff}`;
  if (runs + messages + notices > 0) log('info', 'diagnosis.retention', { runs, messages, notices });
  return { runs, messages, notices };
}
