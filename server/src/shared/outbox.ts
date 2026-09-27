import type { Prisma } from '../generated/prisma/client.js';
import type { Db, Tx } from './db.js';
import type { EventBus, EventType } from './events.js';
import { log } from './log.js';
import { tryLock } from './lock.js';
import type { Redis } from './redis.js';
import type { TenantScope } from './tenant/scope.js';

/**
 * 共享 outbox（004 research R8）：业务变更和事件在同一个事务里写入，提交后由 worker 的发布循环发出，保证「提交了就一定发」。
 * 003 的批次表上有自己的一套 eventEmittedAt，以后可以迁移过来（003 README）。
 */
export async function writeEvent(tx: Tx, scope: TenantScope, type: EventType, payload: Record<string, unknown>): Promise<string> {
  const row = await tx.outboxEvent.create({
    data: { tenantId: scope.tenantId, type, payload: { ...payload, tenantId: scope.tenantId } as Prisma.InputJsonValue },
    select: { id: true },
  });
  return row.id;
}

export const OUTBOX_BATCH = 100;
/** 发布失败后的退避：5 秒起，每次翻倍，上限 10 分钟 */
export function backoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 10 * 60_000);
}

/**
 * 发出一批待发事件。事件 id 作为 dedupeId，同一事件重复发布不会产生重复任务。
 * 系统级扫描只取 (tenantId, id)，更新时带上各自的 tenantId。
 * @returns 本次成功发出的条数
 */
export async function publishPending(db: Db, events: Pick<EventBus, 'publish'>, now: Date = new Date()): Promise<number> {
  const due = await db.$queryRaw<Array<{ id: string; tenantId: string; type: string; payload: Record<string, unknown>; attempts: number }>>`
    SELECT "id", "tenantId", "type", "payload", "attempts" FROM "OutboxEvent"
    WHERE "emittedAt" IS NULL AND "nextAttemptAt" <= ${now}
    ORDER BY "createdAt" ASC LIMIT ${OUTBOX_BATCH}`;
  let sent = 0;
  for (const e of due) {
    try {
      await events.publish(e.type as EventType, e.payload, e.id);
      await db.outboxEvent.updateMany({ where: { tenantId: e.tenantId, id: e.id }, data: { emittedAt: new Date() } });
      sent++;
    } catch (err) {
      const attempts = e.attempts + 1;
      await db.outboxEvent.updateMany({
        where: { tenantId: e.tenantId, id: e.id },
        data: { attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) },
      });
      log('warn', 'outbox.publish-failed', { type: e.type, attempts, error: err instanceof Error ? err.name : 'unknown' });
    }
  }
  return sent;
}

/** worker 中的发布循环：每隔 intervalMs 运行一次；多个 worker 之间用 Redis 锁保证同一时刻只有一个在发 */
export function startOutboxLoop(db: Db, redis: Redis, events: Pick<EventBus, 'publish'>, intervalMs = 2_000): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    const lock = await tryLock(redis, 'lock:outbox', 60_000).catch(() => null);
    if (lock) {
      try {
        while ((await publishPending(db, events)) === OUTBOX_BATCH && !stopped);
      } catch (err) {
        log('error', 'outbox.loop', { error: err instanceof Error ? err.name : 'unknown' });
      } finally {
        await lock.release().catch(() => undefined);
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };
  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
