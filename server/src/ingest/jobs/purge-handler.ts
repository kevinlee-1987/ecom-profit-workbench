import { z } from 'zod';
import type { EventBus } from '../../shared/events.js';
import type { PurgeAcker } from '../../shared/purge-ack.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';
import { safeLog } from '../core/safe-log.js';
import type { IngestDeps } from '../deps.js';
import { deleteStoreRawFiles } from '../services/store-data.service.js';

export const INGEST_EVENTS_QUEUE = 'ingest-events';

const storePurge = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1) });
const tenantPurge = z.object({ tenantId: z.string().min(1) });

type PurgeDeps = Pick<IngestDeps, 'db' | 'storage'>;

/** 删除一个店铺在 003 的全部数据（幂等：重复执行时没有可删的就什么都不做） */
async function purgeStoreData(deps: PurgeDeps, scope: TenantScope, storeId: string): Promise<void> {
  // 先删原始文件，再删批次（行错误随批次级联删除）
  await deleteStoreRawFiles(deps, scope, storeId);
  const where = { tenantId: scope.tenantId, storeId };
  await deps.db.$transaction([
    deps.db.order.deleteMany({ where }),
    deps.db.billFlow.deleteMany({ where }),
    deps.db.promoDaily.deleteMany({ where }),
    deps.db.productDaily.deleteMany({ where }),
    deps.db.promoRealtimeSnapshot.deleteMany({ where }),
    deps.db.syncStatus.deleteMany({ where }),
    deps.db.syncRoundSummary.deleteMany({ where }),
    deps.db.ingestBatch.deleteMany({ where }),
  ]);
}

/** store.purge {tenantId, storeId}（003 T070）：删除该店铺的结构化数据、批次、同步状态和原始文件，完成后确认 */
export async function handleStorePurge(deps: PurgeDeps, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = storePurge.parse(payload);
  await purgeStoreData(deps, tenantScope(p.tenantId), p.storeId);
  await acker.purgeAck(p.tenantId, p.storeId, 'ingest');
  safeLog('info', 'ingest.store-purge', { tenantId: p.tenantId, storeId: p.storeId });
}

/** tenant.purge {tenantId}：删除该租户剩余的全部 003 数据，包括采集错误和同步轮次统计 */
export async function handleTenantPurge(deps: PurgeDeps, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = tenantPurge.parse(payload);
  const scope = tenantScope(p.tenantId);
  const stores = await deps.db.ingestBatch.findMany({ where: { tenantId: scope.tenantId }, distinct: ['storeId'], select: { storeId: true } });
  for (const s of stores) await purgeStoreData(deps, scope, s.storeId);
  const where = { tenantId: scope.tenantId };
  await deps.db.$transaction([
    deps.db.order.deleteMany({ where }),
    deps.db.billFlow.deleteMany({ where }),
    deps.db.promoDaily.deleteMany({ where }),
    deps.db.productDaily.deleteMany({ where }),
    deps.db.promoRealtimeSnapshot.deleteMany({ where }),
    deps.db.syncStatus.deleteMany({ where }),
    deps.db.syncRoundSummary.deleteMany({ where }),
    deps.db.extensionErrorReport.deleteMany({ where }),
  ]);
  await acker.purgeAck(p.tenantId, null, 'ingest');
  safeLog('info', 'ingest.tenant-purge', { tenantId: p.tenantId });
}

/** 在 worker 启动时登记 003 的事件订阅（队列 ingest-events） */
export function subscribeIngestEvents(bus: Pick<EventBus, 'subscribe'>, deps: PurgeDeps, acker: PurgeAcker): void {
  bus.subscribe('store.purge', INGEST_EVENTS_QUEUE, (payload) => handleStorePurge(deps, acker, payload));
  bus.subscribe('tenant.purge', INGEST_EVENTS_QUEUE, (payload) => handleTenantPurge(deps, acker, payload));
}
