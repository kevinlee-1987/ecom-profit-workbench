import type { Job } from 'bullmq';
import type { EventBus } from '../../shared/events.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { PUSH_EVENTS_QUEUE, type PushDeps } from '../deps.js';
import { enqueuePush } from '../services/enqueue.service.js';
import { noticeQuota, noticeSyncPaused, noticeTransfer } from '../templates/index.js';

/**
 * 系统通知推送（007 T043、research R11）：在队列 push-events 上订阅 001 的事件，只处理开启了「系统提醒」的租户。
 * - store.transferred → 推给原租户（fromTenantId），dedupeKey transfer:{fromStoreId}:{at}
 * - notify.requested：QUOTA_NEAR_LIMIT → NOTICE_QUOTA，SYNC_PAUSED_BY_PLAN → NOTICE_SYNC_PAUSED；
 *   STORE_TRANSFERRED_OUT 已由 store.transferred 处理，其他类型只保留站内信。dedupeKey notify:{事件 ID}
 */
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));

export async function onStoreTransferred(deps: Pick<PushDeps, 'db' | 'queue'>, payload: Record<string, unknown>): Promise<string | null> {
  const from = str(payload['fromTenantId']);
  const storeId = str(payload['fromStoreId']);
  if (!from || !storeId) return null;
  const at = str(payload['at']) || new Date().toISOString();
  const store = await deps.db.store.findFirst({ where: { tenantId: from, id: storeId }, select: { name: true } });
  return enqueuePush(deps, tenantScope(from), { type: 'NOTICE_TRANSFER', dedupeKey: `transfer:${storeId}:${at}`, refId: storeId, content: noticeTransfer(store?.name ?? '（已转出的店铺）', at), switch: 'notice' });
}

export async function onNotifyRequested(deps: Pick<PushDeps, 'db' | 'queue'>, payload: Record<string, unknown>, eventId: string): Promise<string | null> {
  const tenantId = str(payload['tenantId']);
  const type = str(payload['type']);
  const p = (payload['payload'] ?? {}) as Record<string, unknown>;
  if (!tenantId) return null;
  const scope = tenantScope(tenantId);
  const dedupeKey = `notify:${eventId}`;
  if (type === 'QUOTA_NEAR_LIMIT') {
    const what = str(p['kind']) === 'SYNC' ? '同步' : '体检';
    const reset = str(p['resetAt']) || '下个周期';
    return enqueuePush(deps, scope, { type: 'NOTICE_QUOTA', dedupeKey, refId: eventId, content: noticeQuota(what, num(p['used']), num(p['limit']), reset), switch: 'notice' });
  }
  if (type === 'SYNC_PAUSED_BY_PLAN') {
    const paused = await deps.db.store.findMany({ where: { tenantId, status: 'ACTIVE', syncEnabled: false }, select: { name: true }, orderBy: { boundAt: 'asc' } });
    return enqueuePush(deps, scope, { type: 'NOTICE_SYNC_PAUSED', dedupeKey, refId: eventId, content: noticeSyncPaused(paused.map((s) => s.name)), switch: 'notice' });
  }
  return null;
}

/** job.id 形如 notify.requested|{outbox 事件 ID} */
const eventIdOf = (job: Job) => String(job.id ?? '').split('|').pop() ?? '';

export function subscribePushEvents(bus: Pick<EventBus, 'subscribe'>, deps: PushDeps): void {
  bus.subscribe('store.transferred', PUSH_EVENTS_QUEUE, async (payload) => void (await onStoreTransferred(deps, payload)));
  bus.subscribe('notify.requested', PUSH_EVENTS_QUEUE, async (payload, job) => void (await onNotifyRequested(deps, payload, eventIdOf(job))));
}
