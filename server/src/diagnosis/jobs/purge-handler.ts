import type { EventBus } from '../../shared/events.js';
import type { Db } from '../../shared/db.js';
import type { PurgeAcker } from '../../shared/purge-ack.js';
import { log } from '../../shared/log.js';
import { PUSH_EVENTS_QUEUE } from '../../push/deps.js';

/**
 * 007 的数据删除（T047、research R14），在队列 push-events 上订阅：
 * - store.purge {tenantId, storeId}：删除体检范围包含该店的 DiagnosisRun（报告里有该店数据）和该店的 SyncStaleNotice
 * - tenant.purge {tenantId}：删除该租户的 DiagnosisRun、PushConfig、PushMessage、SyncStaleNotice
 * 删除是幂等的；完成后确认 purgeAck(tenantId, storeId?, 'diagnosis')。
 */
export async function purgeStoreDiagnosis(db: Db, tenantId: string, storeId: string): Promise<void> {
  await db.$transaction([
    db.$executeRaw`DELETE FROM "DiagnosisRun" WHERE "tenantId" = ${tenantId} AND ${storeId} = ANY("storeIds")`,
    db.syncStaleNotice.deleteMany({ where: { tenantId, storeId } }),
  ]);
}

export async function purgeTenantDiagnosis(db: Db, tenantId: string): Promise<void> {
  await db.$transaction([
    db.diagnosisRun.deleteMany({ where: { tenantId } }),
    db.pushMessage.deleteMany({ where: { tenantId } }),
    db.syncStaleNotice.deleteMany({ where: { tenantId } }),
    db.pushConfig.deleteMany({ where: { tenantId } }),
  ]);
}

export function subscribeDiagnosisPurge(bus: Pick<EventBus, 'subscribe'>, db: Db, acker: PurgeAcker): void {
  bus.subscribe('store.purge', PUSH_EVENTS_QUEUE, async (payload) => {
    const tenantId = String(payload['tenantId'] ?? '');
    const storeId = String(payload['storeId'] ?? '');
    if (!tenantId || !storeId) return;
    await purgeStoreDiagnosis(db, tenantId, storeId);
    await acker.purgeAck(tenantId, storeId, 'diagnosis');
    log('info', 'diagnosis.store-purge', { tenantId, storeId });
  });
  bus.subscribe('tenant.purge', PUSH_EVENTS_QUEUE, async (payload) => {
    const tenantId = String(payload['tenantId'] ?? '');
    if (!tenantId) return;
    await purgeTenantDiagnosis(db, tenantId);
    await acker.purgeAck(tenantId, null, 'diagnosis');
    log('info', 'diagnosis.tenant-purge', { tenantId });
  });
}
