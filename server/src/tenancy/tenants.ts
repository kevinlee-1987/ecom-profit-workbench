import type { MemberRole } from '../generated/prisma/enums.js';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { HttpError } from '../shared/http-error.js';

type DbLike = Db | Tx;

/** 一个人最多拥有的租户数（FR-029） */
export const MAX_OWNED_TENANTS = 5;

export interface TenantSummary {
  id: string;
  name: string;
  role: MemberRole;
  status: string;
}

/**
 * 用户所属的全部租户。这是身份层的跨租户查询（按用户查成员关系），用显式的 raw SQL，不经过租户守卫；
 * 只返回租户名称和角色，不涉及业务数据。
 */
export function listUserTenants(db: DbLike, userId: string): Promise<TenantSummary[]> {
  return db.$queryRaw<TenantSummary[]>`
    SELECT t."id", t."name", m."role", t."status"::text AS "status"
    FROM "Membership" m JOIN "Tenant" t ON t."id" = m."tenantId"
    WHERE m."userId" = ${userId}
    ORDER BY m."joinedAt" ASC`;
}

async function countOwned(db: DbLike, userId: string): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "Membership" WHERE "userId" = ${userId} AND "role" = 'OWNER'`;
  return Number(rows[0]?.n ?? 0);
}

/** 新建租户，本人成为 OWNER，套餐取默认套餐；已拥有 5 个租户时 409 TENANT_LIMIT（FR-029） */
export async function createTenantWithOwner(tx: Tx, p: { userId: string; name: string; planCode: string; now?: Date }): Promise<{ id: string; name: string }> {
  const name = p.name.trim().slice(0, 40);
  if (!name) throw new HttpError(400, 'VALIDATION', '租户名称不能为空');
  if ((await countOwned(tx, p.userId)) >= MAX_OWNED_TENANTS) throw new HttpError(409, 'TENANT_LIMIT', `每个账号最多拥有 ${MAX_OWNED_TENANTS} 个租户`);
  const tenant = await tx.tenant.create({ data: { name, ownerUserId: p.userId } });
  await tx.membership.create({ data: { tenantId: tenant.id, userId: p.userId, role: 'OWNER' } });
  await tx.tenantPlan.create({ data: { tenantId: tenant.id, planCode: p.planCode, effectiveFrom: p.now ?? new Date(), reason: 'signup' } });
  await writeAudit(tx, { tenantId: tenant.id, actorType: 'USER', actorId: p.userId, action: 'tenant.create', targetType: 'Tenant', targetId: tenant.id, after: { name } });
  return { id: tenant.id, name: tenant.name };
}

/**
 * 接受这个手机号的全部待处理邀请（001 T029 的一部分，由登录流程调用）：已过期的标为 EXPIRED，
 * 有效的加入对应租户（已是成员的跳过）。返回加入的租户 ID。
 */
export async function acceptPendingInvitations(tx: Tx, userId: string, phoneHash: string, now: Date = new Date()): Promise<string[]> {
  const pending = await tx.$queryRaw<Array<{ id: string; tenantId: string; role: MemberRole; invitedBy: string; expiresAt: Date }>>`
    SELECT "id", "tenantId", "role", "invitedBy", "expiresAt" FROM "Invitation" WHERE "phoneHash" = ${phoneHash} AND "status" = 'PENDING'`;
  const joined: string[] = [];
  for (const inv of pending) {
    if (inv.expiresAt.getTime() <= now.getTime()) {
      await tx.invitation.updateMany({ where: { tenantId: inv.tenantId, id: inv.id }, data: { status: 'EXPIRED' } });
      continue;
    }
    const existing = await tx.membership.findFirst({ where: { tenantId: inv.tenantId, userId } });
    if (!existing) {
      await tx.membership.create({ data: { tenantId: inv.tenantId, userId, role: inv.role, invitedBy: inv.invitedBy } });
      joined.push(inv.tenantId);
    }
    await tx.invitation.updateMany({ where: { tenantId: inv.tenantId, id: inv.id }, data: { status: 'ACCEPTED' } });
  }
  return joined;
}
