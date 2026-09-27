import type { UserContext } from '../auth/session-resolver.js';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import { log } from '../shared/log.js';
import { notify } from '../shared/notifications.js';
import { writeEvent } from '../shared/outbox.js';
import { roleCan } from '../shared/permissions.js';
import { tenantScope } from '../shared/tenant/scope.js';
import { DELETE_GRACE_MS } from './store-state.js';

/**
 * 注销租户（001 T057、FR-017、research R10）：
 * - 申请：租户改为 PENDING_DELETE，deleteAfter = 当前时间 + 30 天；ACTIVE、UNBOUND 的店铺一起进入待删除（停止同步、看不到数据）；
 *   之后除了撤销，租户的业务接口一律拒绝（session-resolver 的 assertTenantUsable）
 * - 30 天内所有者可以撤销：租户恢复 ACTIVE，随租户一起进入待删除的店铺恢复为 UNBOUND
 * - 到期：每天的 tenant.purge-due 对租户下全部未清除的店铺发出 store.purge（purge.ts）；店铺都清除完后发出 tenant.purge；
 *   各模块都确认后删除成员、邀请、设备令牌等租户级数据，清空会话里的 activeTenantId，设置 purgedAt。审计日志保留
 */

function assertOwner(actor: Pick<UserContext, 'role'>): void {
  if (!roleCan(actor.role, 'tenant.delete')) throw new HttpError(403, 'FORBIDDEN', '只有所有者可以注销租户');
}

export async function requestTenantDelete(db: Db, actor: Pick<UserContext, 'scope' | 'userId' | 'role'>, now: Date = new Date()): Promise<{ deleteAfter: string }> {
  assertOwner(actor);
  const tenantId = actor.scope.tenantId;
  return db.$transaction(async (tx) => {
    const t = await tx.tenant.findUnique({ where: { id: tenantId } });
    if (!t || t.purgedAt) throw notFoundError('租户');
    if (t.status === 'PENDING_DELETE') throw new HttpError(409, 'INVALID_STATE', '租户已在等待删除');
    const deleteAfter = new Date(now.getTime() + DELETE_GRACE_MS);
    await tx.tenant.update({ where: { id: tenantId }, data: { status: 'PENDING_DELETE', deleteAfter } });
    await tx.store.updateMany({
      where: { tenantId, purgedAt: null, status: { in: ['ACTIVE', 'UNBOUND'] } },
      data: { status: 'PENDING_DELETE', syncEnabled: false, deleteAfter },
    });
    await writeAudit(tx, {
      tenantId,
      actorType: 'USER',
      actorId: actor.userId,
      action: 'tenant.delete_request',
      targetType: 'Tenant',
      targetId: tenantId,
      before: { status: 'ACTIVE' },
      after: { status: 'PENDING_DELETE', deleteAfter: deleteAfter.toISOString() },
    });
    await notify(tx, actor.scope, { type: 'DELETE_SCHEDULED', payload: { tenantName: t.name, deleteAfter: deleteAfter.toISOString() } });
    return { deleteAfter: deleteAfter.toISOString() };
  });
}

/** 撤销注销（只能由所有者在到期前操作；此时租户的业务接口已被拒绝，所以按会话里的租户和角色判断） */
export async function cancelTenantDelete(db: Db, actor: Pick<UserContext, 'scope' | 'userId' | 'role'>, now: Date = new Date()): Promise<void> {
  assertOwner(actor);
  const tenantId = actor.scope.tenantId;
  await db.$transaction(async (tx) => {
    const t = await tx.tenant.findUnique({ where: { id: tenantId } });
    if (!t || t.purgedAt) throw notFoundError('租户');
    if (t.status !== 'PENDING_DELETE' || !t.deleteAfter) throw new HttpError(409, 'INVALID_STATE', '租户没有在等待删除');
    if (t.deleteAfter.getTime() <= now.getTime()) throw new HttpError(409, 'INVALID_STATE', '已过撤销期限，数据正在删除');
    await tx.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE', deleteAfter: null } });
    // 只恢复随租户一起进入待删除的店铺；之前单独申请删除的店铺保持原来的删除计划
    await tx.store.updateMany({ where: { tenantId, purgedAt: null, status: 'PENDING_DELETE', deleteAfter: t.deleteAfter }, data: { status: 'UNBOUND', deleteAfter: null } });
    await writeAudit(tx, {
      tenantId,
      actorType: 'USER',
      actorId: actor.userId,
      action: 'tenant.delete_cancel',
      targetType: 'Tenant',
      targetId: tenantId,
      before: { status: 'PENDING_DELETE' },
      after: { status: 'ACTIVE' },
    });
  });
}

/**
 * tenant.purge-due 的租户部分：到期、全部店铺都已清除、还没清除完的租户发出 tenant.purge
 * （每天重发一次，直到各模块都确认；各模块的删除是幂等的）。
 * @returns 本次发出 tenant.purge 的租户数
 */
export async function requestDueTenantPurges(db: Db, now: Date = new Date()): Promise<number> {
  const due = await db.$queryRaw<Array<{ id: string }>>`
    SELECT t."id" FROM "Tenant" t
    WHERE t."status" = 'PENDING_DELETE' AND t."purgedAt" IS NULL AND t."deleteAfter" <= ${now}
      AND NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."tenantId" = t."id" AND s."purgedAt" IS NULL)`;
  for (const t of due) await db.$transaction((tx) => writeEvent(tx, tenantScope(t.id), 'tenant.purge', {}));
  if (due.length > 0) log('info', 'tenancy.tenant-purge-due', { count: due.length });
  return due.length;
}

/** 各模块都确认 tenant.purge 之后：删除 001 自己的租户级数据，设置 purgedAt，写审计 tenant.purged */
export async function finalizeTenantPurge(tx: Tx, tenantId: string, modules: readonly string[], now: Date = new Date()): Promise<boolean> {
  const res = await tx.tenant.updateMany({ where: { id: tenantId, status: 'PENDING_DELETE', purgedAt: null }, data: { purgedAt: now } });
  if (res.count === 0) return false;
  await tx.$executeRaw`DELETE FROM "Membership" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM "Invitation" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM "OwnershipTransfer" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM "DeviceToken" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM "Notification" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM "UsageCounter" WHERE "tenantId" = ${tenantId}`;
  await tx.$executeRaw`UPDATE "Session" SET "activeTenantId" = NULL WHERE "activeTenantId" = ${tenantId}`;
  await tx.$executeRaw`UPDATE "User" SET "lastTenantId" = NULL WHERE "lastTenantId" = ${tenantId}`;
  await writeAudit(tx, { tenantId, actorType: 'SYSTEM', actorId: 'purge', action: 'tenant.purged', targetType: 'Tenant', targetId: tenantId, after: { modules: [...modules] } });
  return true;
}
