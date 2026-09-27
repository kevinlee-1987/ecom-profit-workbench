import { z } from 'zod';
import { writeAudit } from '../shared/audit.js';
import type { Db } from '../shared/db.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import { revokeAllDevicesForUser } from './device-token.js';
import { revokeAllForUser } from './session.js';

/**
 * 运营方后台的只读查询与账号处置（001 T054）。运营方看不到任何经营数据：租户列表只有名称、所有者的脱敏手机号、套餐、店铺数和创建时间。
 * 这些是跨租户的运营查询，用显式的 raw SQL，只选出允许展示的列。
 */
export async function listTenantsForOperator(db: Db, q: { q?: string | null; page?: number }) {
  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const like = `%${(q.q ?? '').trim().slice(0, 40)}%`;
  const rows = await db.$queryRaw<Array<{ id: string; name: string; status: string; createdAt: Date; ownerUserId: string; ownerPhone: string | null; ownerStatus: string | null; planCode: string | null; storeCount: bigint }>>`
    SELECT t."id", t."name", t."status"::text AS "status", t."createdAt", t."ownerUserId", u."status"::text AS "ownerStatus",
           u."phoneMasked" AS "ownerPhone",
           (SELECT tp."planCode" FROM "TenantPlan" tp WHERE tp."tenantId" = t."id" AND tp."effectiveFrom" <= now() ORDER BY tp."effectiveFrom" DESC, tp."createdAt" DESC LIMIT 1) AS "planCode",
           (SELECT count(*) FROM "Store" s WHERE s."tenantId" = t."id" AND s."status" = 'ACTIVE') AS "storeCount"
    FROM "Tenant" t LEFT JOIN "User" u ON u."id" = t."ownerUserId"
    WHERE t."name" ILIKE ${like}
    ORDER BY t."createdAt" DESC
    LIMIT 50 OFFSET ${(page - 1) * 50}`;
  return { page, items: rows.map((r) => ({ ...r, storeCount: Number(r.storeCount), createdAt: r.createdAt.toISOString() })) };
}

const auditQuery = z.object({
  tenantId: z.string().max(64).optional(),
  action: z.string().max(64).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
});

export async function listAuditLogs(db: Db, raw: Record<string, string | undefined>) {
  const p = auditQuery.safeParse(raw);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '查询参数不正确');
  const q = p.data;
  const from = q.from ? new Date(`${q.from}T00:00:00+08:00`) : new Date(0);
  const to = q.to ? new Date(Date.parse(`${q.to}T00:00:00+08:00`) + 86_400_000) : new Date(8.64e15);
  const rows = await db.$queryRaw<Array<{ id: string; tenantId: string | null; actorType: string; actorId: string; action: string; targetType: string; targetId: string; before: unknown; after: unknown; reason: string | null; at: Date }>>`
    SELECT "id", "tenantId", "actorType", "actorId", "action", "targetType", "targetId", "before", "after", "reason", "at" FROM "AuditLog"
    WHERE (${q.tenantId ?? null}::text IS NULL OR "tenantId" = ${q.tenantId ?? null})
      AND (${q.action ?? null}::text IS NULL OR "action" = ${q.action ?? null})
      AND "at" >= ${from} AND "at" < ${to}
    ORDER BY "at" DESC LIMIT 100 OFFSET ${(q.page - 1) * 100}`;
  return { page: q.page, items: rows.map((r) => ({ ...r, at: r.at.toISOString() })) };
}

/** 停用用户（FR-027）：一个事务里改状态、删除全部会话、撤销全部设备令牌，并写审计 */
export async function setUserStatus(db: Db, operatorId: string, userId: string, enable: boolean, body: unknown): Promise<void> {
  const p = z.object({ reason: z.string().trim().min(1).max(200) }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写原因');
  const user = await db.user.findUnique({ where: { id: userId }, select: { status: true, lastTenantId: true } });
  if (!user) throw notFoundError('用户');
  // 只允许 ACTIVE ↔ DISABLED；已注销（DELETED）的账号不能被重新启用
  if (user.status !== (enable ? 'DISABLED' : 'ACTIVE')) throw new HttpError(409, 'INVALID_STATE', enable ? '该账号不是停用状态' : '该账号不是正常状态');
  await db.$transaction(async (tx) => {
    const r = await tx.user.updateMany({ where: { id: userId, status: user.status }, data: { status: enable ? 'ACTIVE' : 'DISABLED' } });
    if (r.count !== 1) throw new HttpError(409, 'INVALID_STATE', '账号状态已变化，请刷新后重试');
    if (!enable) {
      await revokeAllForUser(tx, userId);
      await revokeAllDevicesForUser(tx, userId, 'USER_DISABLED');
    }
    await writeAudit(tx, {
      tenantId: user.lastTenantId,
      actorType: 'OPERATOR',
      actorId: operatorId,
      action: enable ? 'user.enable' : 'user.disable',
      targetType: 'User',
      targetId: userId,
      before: { status: user.status },
      after: { status: enable ? 'ACTIVE' : 'DISABLED' },
      reason: p.data.reason,
    });
  });
}

