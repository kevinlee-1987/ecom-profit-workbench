import type { Prisma } from '../generated/prisma/client.js';
import type { Tx } from './db.js';
import { writeEvent } from './outbox.js';
import type { TenantScope } from './tenant/scope.js';

/**
 * 站内通知（001 research R15，T008）：写入 Notification，同时经 outbox 发出 notify.requested，
 * 由 007 订阅后推送企业微信；007 实现前只有站内信。payload 中不放手机号明文和经营数据明细。
 */
export type NotificationType = 'STORE_TRANSFERRED_OUT' | 'QUOTA_NEAR_LIMIT' | 'SYNC_PAUSED_BY_PLAN' | 'DELETE_SCHEDULED';

export async function notify(tx: Tx, scope: TenantScope, n: { userId?: string; type: NotificationType; payload: Record<string, string | number | boolean | null> }): Promise<void> {
  await tx.notification.create({
    data: { tenantId: scope.tenantId, ...(n.userId ? { userId: n.userId } : {}), type: n.type, payload: n.payload as Prisma.InputJsonValue },
  });
  await writeEvent(tx, scope, 'notify.requested', { ...(n.userId ? { userId: n.userId } : {}), type: n.type, payload: n.payload });
}
