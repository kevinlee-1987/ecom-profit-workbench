import type { Db } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { beijingToday } from '../filter.js';

/** 今天（北京时间）的推广实时快照（006 T023）：只用于在计划行上附加显示，不参与任何合计（FR-010） */
export interface RealtimeRow {
  storeId: string;
  planId: string;
  spend: string;
  gmv: string;
  capturedAt: string;
}

export async function todayRealtime(db: Db, scope: TenantScope, storeIds: readonly string[], now: Date): Promise<RealtimeRow[]> {
  if (storeIds.length === 0) return [];
  const rows = await db.promoRealtimeSnapshot.findMany({
    where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] }, bizDate: new Date(`${beijingToday(now)}T00:00:00Z`) },
    orderBy: { capturedAt: 'desc' },
  });
  const latest = new Map<string, RealtimeRow>();
  for (const r of rows) {
    const k = `${r.storeId}|${r.planId}`;
    if (!latest.has(k)) latest.set(k, { storeId: r.storeId, planId: r.planId, spend: r.spend.toFixed(4), gmv: r.gmv.toFixed(4), capturedAt: r.capturedAt.toISOString() });
  }
  return [...latest.values()];
}
