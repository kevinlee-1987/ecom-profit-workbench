import { alert } from '../shared/alert.js';
import { writeAudit } from '../shared/audit.js';
import type { Db } from '../shared/db.js';
import { log } from '../shared/log.js';
import { writeEvent } from '../shared/outbox.js';
import type { PurgeAcker, PurgeModule } from '../shared/purge-ack.js';
import type { Redis } from '../shared/redis.js';
import { tenantScope } from '../shared/tenant/scope.js';
import { finalizeTenantPurge } from './tenant-delete.js';

/**
 * 永久删除的协调（001 research R10，T036）：各模块只删自己的数据，001 只负责发事件和收确认。
 * 需要确认的模块：003 ingest、004 costs、005 profit；007 落地后加入 diagnosis。
 */
export const REQUIRED_PURGE_MODULES: readonly PurgeModule[] = ['ingest', 'costs', 'profit'];

/** 超过这个时间仍有模块没有确认时告警 */
export const PURGE_ACK_ALERT_MS = 24 * 3_600_000;

/**
 * 每天运行的 tenant.purge-due：对到期的待删除店铺发出 store.purge（还没清除完之前每天重发一次，各模块的删除是幂等的）；
 * 到期超过 24 小时仍未清除完的店铺告警。系统级扫描只取 (tenantId, storeId)。
 * @returns 本次发出的店铺数
 */
export async function requestDuePurges(db: Db, redis: Redis, now: Date = new Date()): Promise<number> {
  // 单独申请删除且到期的店铺，以及已到期的待注销租户下的全部未清除店铺（包括已转出的店铺，T057）
  const due = await db.$queryRaw<Array<{ tenantId: string; id: string; deleteAfter: Date }>>`
    SELECT s."tenantId", s."id",
           LEAST(CASE WHEN s."status" = 'PENDING_DELETE' THEN s."deleteAfter" END, CASE WHEN t."status" = 'PENDING_DELETE' THEN t."deleteAfter" END) AS "deleteAfter"
    FROM "Store" s JOIN "Tenant" t ON t."id" = s."tenantId"
    WHERE s."purgedAt" IS NULL
      AND ((s."status" = 'PENDING_DELETE' AND s."deleteAfter" <= ${now}) OR (t."status" = 'PENDING_DELETE' AND t."deleteAfter" <= ${now}))`;
  for (const s of due) {
    await db.$transaction((tx) => writeEvent(tx, tenantScope(s.tenantId), 'store.purge', { storeId: s.id }));
    if (now.getTime() - s.deleteAfter.getTime() > PURGE_ACK_ALERT_MS) {
      await alert(redis, { code: 'PURGE_STALLED', tenantId: s.tenantId, storeId: s.id, details: { hoursOverdue: Math.floor((now.getTime() - s.deleteAfter.getTime()) / 3_600_000) } });
    }
  }
  if (due.length > 0) log('info', 'tenancy.purge-due', { count: due.length });
  return due.length;
}

/** PurgeAcker 的正式实现：写入确认；某家店铺的全部模块都确认后设置 purgedAt，并写审计 store.purged；租户（storeId 为空）确认完后收尾（T057） */
export class DbPurgeAcker implements PurgeAcker {
  constructor(
    private readonly db: Db,
    private readonly required: readonly PurgeModule[] = REQUIRED_PURGE_MODULES,
  ) {}

  async purgeAck(tenantId: string, storeId: string | null, module: PurgeModule): Promise<void> {
    const storeKey = storeId ?? '';
    await this.db.purgeAck.upsert({
      where: { tenantId_storeKey_module: { tenantId, storeKey, module } },
      create: { tenantId, storeKey, module },
      update: {},
    });
    const acked = await this.db.purgeAck.findMany({ where: { tenantId, storeKey }, select: { module: true } });
    const done = this.required.every((m) => acked.some((a) => a.module === m));
    if (!done) return;
    if (!storeId) {
      await this.db.$transaction((tx) => finalizeTenantPurge(tx, tenantId, this.required));
      return;
    }
    await this.db.$transaction(async (tx) => {
      const res = await tx.store.updateMany({ where: { tenantId, id: storeId, purgedAt: null }, data: { purgedAt: new Date() } });
      if (res.count === 1) {
        await writeAudit(tx, { tenantId, actorType: 'SYSTEM', actorId: 'purge', action: 'store.purged', targetType: 'Store', targetId: storeId, after: { modules: [...this.required] } });
      }
    });
  }
}
