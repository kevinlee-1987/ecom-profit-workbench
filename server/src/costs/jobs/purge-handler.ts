import { z } from 'zod';
import type { EventBus } from '../../shared/events.js';
import { log } from '../../shared/log.js';
import type { PurgeAcker } from '../../shared/purge-ack.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import type { CostDeps } from '../deps.js';
import { COST_EVENTS_QUEUE } from './queue.js';

const storePurge = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1) });
const tenantPurge = z.object({ tenantId: z.string().min(1) });

/**
 * store.purge {tenantId, storeId}（004 T048）：删除该店铺的店铺级成本、费用配置、SKU 目录、导入批次和预览行。
 * 共用成本（storeId 为空）属于整个租户，不在这里删。删除幂等，完成后确认。
 */
export async function handleCostStorePurge(deps: Pick<CostDeps, 'db'>, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = storePurge.parse(payload);
  const where = { tenantId: tenantScope(p.tenantId).tenantId, storeId: p.storeId };
  await deps.db.$transaction([
    deps.db.costRecord.deleteMany({ where }),
    deps.db.sellerFeeConfig.deleteMany({ where }),
    deps.db.skuCatalog.deleteMany({ where }),
    deps.db.costImportRow.deleteMany({ where: { tenantId: p.tenantId, batch: { storeId: p.storeId } } }),
    deps.db.costImportBatch.deleteMany({ where }),
  ]);
  await acker.purgeAck(p.tenantId, p.storeId, 'costs');
  log('info', 'costs.store-purge', { tenantId: p.tenantId, storeId: p.storeId });
}

/** tenant.purge {tenantId}：再删除共用成本、变更历史和该租户的 outbox 事件（以及还没删掉的店铺级数据） */
export async function handleCostTenantPurge(deps: Pick<CostDeps, 'db'>, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = tenantPurge.parse(payload);
  const where = { tenantId: tenantScope(p.tenantId).tenantId };
  await deps.db.$transaction([
    deps.db.costRecord.deleteMany({ where }),
    deps.db.sellerFeeConfig.deleteMany({ where }),
    deps.db.skuCatalog.deleteMany({ where }),
    deps.db.costImportRow.deleteMany({ where }),
    deps.db.costImportBatch.deleteMany({ where }),
    deps.db.costChangeLog.deleteMany({ where }),
    deps.db.outboxEvent.deleteMany({ where }),
  ]);
  await acker.purgeAck(p.tenantId, null, 'costs');
  log('info', 'costs.tenant-purge', { tenantId: p.tenantId });
}

export function subscribeCostPurge(bus: Pick<EventBus, 'subscribe'>, deps: Pick<CostDeps, 'db'>, acker: PurgeAcker): void {
  bus.subscribe('store.purge', COST_EVENTS_QUEUE, (payload) => handleCostStorePurge(deps, acker, payload));
  bus.subscribe('tenant.purge', COST_EVENTS_QUEUE, (payload) => handleCostTenantPurge(deps, acker, payload));
}
