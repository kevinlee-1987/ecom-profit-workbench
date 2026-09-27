import { z } from 'zod';
import type { EventBus } from '../../shared/events.js';
import { log } from '../../shared/log.js';
import type { PurgeAcker } from '../../shared/purge-ack.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import type { ProfitDeps } from '../deps.js';
import { PROFIT_EVENTS_QUEUE } from './queue.js';

const storePurge = z.object({ tenantId: z.string().min(1), storeId: z.string().min(1) });
const tenantPurge = z.object({ tenantId: z.string().min(1) });

async function purge(deps: Pick<ProfitDeps, 'db'>, tenantId: string, storeId?: string): Promise<void> {
  const where = { tenantId: tenantScope(tenantId).tenantId, ...(storeId ? { storeId } : {}) };
  await deps.db.$transaction([
    deps.db.orderProfit.deleteMany({ where }), // 费用项级联删除
    deps.db.orderProfitEvent.deleteMany({ where }),
    deps.db.profitDaily.deleteMany({ where }),
    deps.db.productBreakeven.deleteMany({ where }),
    deps.db.planProfitability.deleteMany({ where }),
    deps.db.unmatchedBillFlow.deleteMany({ where }),
    deps.db.unallocatedPromo.deleteMany({ where }),
    deps.db.profitRun.deleteMany({ where }),
    deps.db.storeProfitState.deleteMany({ where }),
    ...(storeId ? [] : [deps.db.feeRule.deleteMany({ where })]),
  ]);
}

/**
 * store.purge / tenant.purge（005 T082）：删除该店铺（或该租户）的全部利润结果；tenant.purge 时再删除费率覆盖值。
 * 删除幂等，完成后确认。
 */
export async function handleProfitStorePurge(deps: Pick<ProfitDeps, 'db'>, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = storePurge.parse(payload);
  await purge(deps, p.tenantId, p.storeId);
  await acker.purgeAck(p.tenantId, p.storeId, 'profit');
  log('info', 'profit.store-purge', { tenantId: p.tenantId, storeId: p.storeId });
}

export async function handleProfitTenantPurge(deps: Pick<ProfitDeps, 'db'>, acker: PurgeAcker, payload: unknown): Promise<void> {
  const p = tenantPurge.parse(payload);
  await purge(deps, p.tenantId);
  await acker.purgeAck(p.tenantId, null, 'profit');
  log('info', 'profit.tenant-purge', { tenantId: p.tenantId });
}

export function subscribeProfitPurge(bus: Pick<EventBus, 'subscribe'>, deps: Pick<ProfitDeps, 'db'>, acker: PurgeAcker): void {
  bus.subscribe('store.purge', PROFIT_EVENTS_QUEUE, (payload) => handleProfitStorePurge(deps, acker, payload));
  bus.subscribe('tenant.purge', PROFIT_EVENTS_QUEUE, (payload) => handleProfitTenantPurge(deps, acker, payload));
}
