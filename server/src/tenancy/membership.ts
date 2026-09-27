import { z } from 'zod';
import type { AuthConfig } from '../auth/config.js';
import { maskPhone, normalizePhone, phoneHash } from '../auth/phone-crypto.js';
import type { UserContext } from '../auth/session-resolver.js';
import { writeAudit } from '../shared/audit.js';
import type { Db } from '../shared/db.js';
import { forbiddenError, HttpError, notFoundError } from '../shared/http-error.js';
import { roleCan, type Action } from '../shared/permissions.js';
import type { TenantScope } from '../shared/tenant/scope.js';

/**
 * 成员、邀请、所有权转让（001 US3，T029）。每个操作先按权限矩阵校验；每个租户恰好一个 OWNER：
 * OWNER 不能被移除、不能改自己的角色，只能通过转让所有权变更（FR-030）。
 */
export const INVITATION_TTL_MS = 7 * 24 * 3_600_000;

export interface MembershipDeps {
  db: Db;
  cfg: Pick<AuthConfig, 'phoneHmacKey'>;
}

function need(actor: UserContext, action: Action): void {
  if (!roleCan(actor.role, action)) throw forbiddenError();
}

export async function listMembers(db: Db, scope: TenantScope) {
  const members = await db.membership.findMany({ where: { tenantId: scope.tenantId }, orderBy: { joinedAt: 'asc' } });
  const users = await db.user.findMany({ where: { id: { in: members.map((m) => m.userId) } }, select: { id: true, nickname: true, phoneMasked: true } });
  const byId = new Map(users.map((u) => [u.id, u]));
  const invitations = await db.invitation.findMany({ where: { tenantId: scope.tenantId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
  const transfer = await db.ownershipTransfer.findFirst({ where: { tenantId: scope.tenantId, status: 'PENDING' } });
  return {
    members: members.map((m) => ({ userId: m.userId, nickname: byId.get(m.userId)?.nickname ?? '', phoneMasked: byId.get(m.userId)?.phoneMasked ?? '', role: m.role, joinedAt: m.joinedAt.toISOString() })),
    invitations: invitations.map((i) => ({ id: i.id, phoneMasked: i.phoneMasked, role: i.role, expiresAt: i.expiresAt.toISOString() })),
    pendingTransfer: transfer ? { id: transfer.id, fromUserId: transfer.fromUserId, toUserId: transfer.toUserId } : null,
  };
}

const inviteBody = z.object({ phone: z.string().min(1).max(20), role: z.enum(['ADMIN', 'VIEWER']) });

/** 按手机号邀请（7 天有效）；对方用这个手机号登录后自动加入。已是成员时 409；同一手机号的旧邀请作废 */
export async function invite(deps: MembershipDeps, actor: UserContext, body: unknown, now: Date = new Date()) {
  need(actor, 'member.invite');
  const p = inviteBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写手机号，角色只能是管理员或只读成员');
  const phone = normalizePhone(p.data.phone);
  const hash = phoneHash(phone, deps.cfg.phoneHmacKey);
  const existingUser = await deps.db.user.findUnique({ where: { phoneHash: hash }, select: { id: true } });
  if (existingUser && (await deps.db.membership.findFirst({ where: { tenantId: actor.scope.tenantId, userId: existingUser.id } }))) {
    throw new HttpError(409, 'ALREADY_MEMBER', '这个手机号已经是成员');
  }
  return deps.db.$transaction(async (tx) => {
    await tx.invitation.updateMany({ where: { tenantId: actor.scope.tenantId, phoneHash: hash, status: 'PENDING' }, data: { status: 'REVOKED' } });
    const inv = await tx.invitation.create({
      data: { tenantId: actor.scope.tenantId, phoneHash: hash, phoneMasked: maskPhone(phone), role: p.data.role, invitedBy: actor.userId, expiresAt: new Date(now.getTime() + INVITATION_TTL_MS) },
    });
    await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'member.invite', targetType: 'Invitation', targetId: inv.id, after: { phone: inv.phoneMasked, role: inv.role } });
    return { id: inv.id, phoneMasked: inv.phoneMasked, role: inv.role, expiresAt: inv.expiresAt.toISOString() };
  });
}

export async function revokeInvitation(deps: MembershipDeps, actor: UserContext, invitationId: string): Promise<void> {
  need(actor, 'member.invite');
  const res = await deps.db.invitation.updateMany({ where: { tenantId: actor.scope.tenantId, id: invitationId, status: 'PENDING' }, data: { status: 'REVOKED' } });
  if (res.count !== 1) throw notFoundError('邀请');
}

/** 修改成员角色：只有 OWNER 可以；不能修改 OWNER 的角色 */
export async function changeRole(deps: MembershipDeps, actor: UserContext, userId: string, body: unknown): Promise<void> {
  need(actor, 'member.roleChange');
  const p = z.object({ role: z.enum(['ADMIN', 'VIEWER']) }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '角色只能是管理员或只读成员');
  await deps.db.$transaction(async (tx) => {
    const m = await tx.membership.findFirst({ where: { tenantId: actor.scope.tenantId, userId } });
    if (!m) throw notFoundError('成员');
    if (m.role === 'OWNER') throw new HttpError(409, 'OWNER_IMMUTABLE', '所有者的角色不能修改，请使用转让所有权');
    await tx.membership.updateMany({ where: { tenantId: actor.scope.tenantId, userId }, data: { role: p.data.role } });
    await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'member.role_change', targetType: 'Membership', targetId: m.id, before: { role: m.role }, after: { role: p.data.role } });
  });
}

/**
 * 移除成员（US3-3）：删除成员关系；该成员在这个租户下的会话立即失去租户（下一次请求 401），插件设备令牌同时撤销。
 * OWNER 不能被移除；ADMIN 不能移除其他 ADMIN。
 */
export async function removeMember(deps: MembershipDeps, actor: UserContext, userId: string): Promise<void> {
  need(actor, 'member.remove');
  await deps.db.$transaction(async (tx) => {
    const m = await tx.membership.findFirst({ where: { tenantId: actor.scope.tenantId, userId } });
    if (!m) throw notFoundError('成员');
    if (m.role === 'OWNER') throw new HttpError(409, 'OWNER_IMMUTABLE', '所有者不能被移除，请先转让所有权');
    if (actor.role === 'ADMIN' && m.role === 'ADMIN') throw forbiddenError();
    await tx.membership.deleteMany({ where: { tenantId: actor.scope.tenantId, userId } });
    await tx.session.updateMany({ where: { userId, activeTenantId: actor.scope.tenantId }, data: { activeTenantId: null } });
    await tx.deviceToken.updateMany({ where: { tenantId: actor.scope.tenantId, userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'MEMBER_REMOVED' } });
    await tx.ownershipTransfer.updateMany({ where: { tenantId: actor.scope.tenantId, toUserId: userId, status: 'PENDING' }, data: { status: 'CANCELLED', decidedAt: new Date() } });
    await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'member.remove', targetType: 'Membership', targetId: m.id, before: { userId, role: m.role } });
  });
}

/** 发起所有权转让：对方必须是 ADMIN；同一时间只有一个待确认的转让 */
export async function requestOwnershipTransfer(deps: MembershipDeps, actor: UserContext, body: unknown): Promise<{ id: string }> {
  need(actor, 'owner.transfer');
  const p = z.object({ toUserId: z.string().min(1).max(64) }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '缺少 toUserId');
  return deps.db.$transaction(async (tx) => {
    const target = await tx.membership.findFirst({ where: { tenantId: actor.scope.tenantId, userId: p.data.toUserId } });
    if (!target) throw notFoundError('成员');
    if (target.role !== 'ADMIN') throw new HttpError(409, 'TARGET_NOT_ADMIN', '只能转让给管理员');
    await tx.ownershipTransfer.updateMany({ where: { tenantId: actor.scope.tenantId, status: 'PENDING' }, data: { status: 'CANCELLED', decidedAt: new Date() } });
    const t = await tx.ownershipTransfer.create({ data: { tenantId: actor.scope.tenantId, fromUserId: actor.userId, toUserId: p.data.toUserId } });
    return { id: t.id };
  });
}

/** 接受所有权转让（US3-4）：对方成为 OWNER，原 OWNER 变为 ADMIN */
export async function acceptOwnershipTransfer(deps: MembershipDeps, actor: UserContext, transferId: string): Promise<void> {
  await deps.db.$transaction(async (tx) => {
    const t = await tx.ownershipTransfer.findFirst({ where: { tenantId: actor.scope.tenantId, id: transferId, status: 'PENDING' } });
    if (!t || t.toUserId !== actor.userId) throw notFoundError('转让请求');
    // 先把原 OWNER 降为 ADMIN，再提升对方，保持「最多一个 OWNER」的部分唯一索引
    await tx.membership.updateMany({ where: { tenantId: actor.scope.tenantId, userId: t.fromUserId, role: 'OWNER' }, data: { role: 'ADMIN' } });
    const up = await tx.membership.updateMany({ where: { tenantId: actor.scope.tenantId, userId: t.toUserId, role: 'ADMIN' }, data: { role: 'OWNER' } });
    if (up.count !== 1) throw new HttpError(409, 'CONFLICT', '成员状态已变化，请重新发起转让');
    await tx.tenant.update({ where: { id: actor.scope.tenantId }, data: { ownerUserId: t.toUserId } });
    await tx.ownershipTransfer.updateMany({ where: { tenantId: actor.scope.tenantId, id: t.id }, data: { status: 'ACCEPTED', decidedAt: new Date() } });
    await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'owner.transfer', targetType: 'Tenant', targetId: actor.scope.tenantId, before: { owner: t.fromUserId }, after: { owner: t.toUserId } });
  });
}

export async function renameTenant(deps: MembershipDeps, actor: UserContext, body: unknown): Promise<{ name: string }> {
  need(actor, 'tenant.rename');
  const p = z.object({ name: z.string().trim().min(1).max(40) }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '名称 1–40 个字');
  await deps.db.tenant.update({ where: { id: actor.scope.tenantId }, data: { name: p.data.name } });
  return { name: p.data.name };
}
