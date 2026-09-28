import { evaluateAlerts } from '../../dashboard/alerts.js';
import { syncStatusByStore } from '../../dashboard/repo/sync.repo.js';
import type { IngestKind } from '../../generated/prisma/client.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { pushNow, type PushDeps } from '../deps.js';
import { enqueuePush } from '../services/enqueue.service.js';
import { noticeSyncStale } from '../templates/index.js';
import { displayLabel } from '../../platforms/index.js';

/**
 * 报表超时推送（007 T044、research R11）：每 10 分钟扫描开启了「系统提醒」的租户，用 006 的 evaluateAlerts 判定超时。
 * 每段超时（staleSince = 最后成功时间，从未成功时为绑定时间）只推一次：新的一段插入 SyncStaleNotice 并推送；
 * 已恢复的写 resolvedAt。暂停同步的店铺不判定。
 */
const KIND_LABEL: Record<string, string> = { ORDER: '订单报表', BILL: '资金报表', PROMO: '推广报表', PRODUCT: '商品报表' };

export async function syncStaleScan(deps: Pick<PushDeps, 'db' | 'queue' | 'clock'>, opts: { tenantIds?: string[] } = {}): Promise<number> {
  const now = pushNow(deps);
  const only = opts.tenantIds ?? null;
  const tenants = await deps.db.$queryRaw<Array<{ tenantId: string }>>`SELECT "tenantId" FROM "PushConfig" WHERE "enabledNotice" = true AND (${only}::text[] IS NULL OR "tenantId" = ANY(${only}::text[]))`;
  let pushed = 0;
  for (const { tenantId } of tenants) {
    const scope = tenantScope(tenantId);
    const stores = await deps.db.store.findMany({ where: { tenantId, status: 'ACTIVE', purgedAt: null }, select: { id: true, name: true, platform: true, shopType: true, syncEnabled: true, boundAt: true } });
    const sync = await syncStatusByStore(deps.db, scope, stores.map((s) => s.id));
    const alerts = evaluateAlerts(
      {
        stores: stores.map((s) => ({ storeId: s.id, storeName: s.name, syncEnabled: s.syncEnabled, boundAt: s.boundAt, sync: sync.get(s.id) ?? [], sellerFeeConfigured: true, rebuilding: false })),
        costCoverage: null,
        missingProducts: [],
        canWrite: { cost: false, sellerFee: false, plan: false },
      },
      now,
    );
    const staleNow = new Set<string>();
    for (const s of alerts.stores) {
      const store = stores.find((x) => x.id === s.storeId);
      for (const k of s.syncStale) {
        const staleSince = new Date(k.lastSuccessAt ?? (store?.boundAt ?? now).toISOString());
        staleNow.add(`${s.storeId}|${k.kind}`);
        const r = await deps.db.syncStaleNotice.createMany({ data: [{ tenantId, storeId: s.storeId, kind: k.kind as IngestKind, staleSince }], skipDuplicates: true });
        if (r.count === 0) continue;
        const id = await enqueuePush(deps, scope, {
          type: 'NOTICE_SYNC_STALE',
          dedupeKey: `stale:${s.storeId}:${k.kind}:${staleSince.toISOString()}`,
          refId: s.storeId,
          content: noticeSyncStale(s.storeName, KIND_LABEL[k.kind] ?? k.kind, k.lastSuccessAt, store ? displayLabel(store.platform, store.shopType) : '平台'),
          switch: 'notice',
        });
        await deps.db.syncStaleNotice.updateMany({ where: { tenantId, storeId: s.storeId, kind: k.kind as IngestKind, staleSince }, data: { notifiedAt: now } });
        if (id) pushed++;
      }
    }
    const open = await deps.db.syncStaleNotice.findMany({ where: { tenantId, resolvedAt: null } });
    const recovered = open.filter((n) => !staleNow.has(`${n.storeId}|${n.kind}`)).map((n) => n.id);
    if (recovered.length) await deps.db.syncStaleNotice.updateMany({ where: { tenantId, id: { in: recovered } }, data: { resolvedAt: now } });
  }
  return pushed;
}
