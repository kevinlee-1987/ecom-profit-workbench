import { z } from 'zod';
import type { Db, Tx } from '../shared/db.js';
import { forbiddenError, HttpError, notFoundError } from '../shared/http-error.js';
import { roleCan } from '../shared/permissions.js';
import { tenantScope } from '../shared/tenant/scope.js';
import type { AuthConfig } from './config.js';
import type { UserContext } from './session-resolver.js';
import { assertTenantUsable, unauthorized } from './session-resolver.js';
import { generateToken, hashToken } from './tokens.js';

/**
 * 插件设备令牌（001 research R3，T041）：随机令牌、只存哈希；30 天不用即过期，每次使用顺延（最多每 10 分钟写一次库）。
 * 已撤销、已过期、成员关系已删除、用户已停用时一律 401。令牌明文只在签发时返回一次。
 */
export const DEVICE_TTL_MS = 30 * 24 * 3_600_000;
const TOUCH_MS = 10 * 60_000;

const issueBody = z.object({
  extensionId: z.string().min(1).max(64),
  tenantId: z.string().min(1).max(64),
  deviceLabel: z.string().trim().min(1).max(40),
});

/** 在 connect 页面签发：extensionId 必须在白名单中，tenantId 必须是本人所属的租户 */
export async function issueDeviceToken(db: Db, cfg: Pick<AuthConfig, 'extensionIds'>, userId: string, body: unknown, now: Date = new Date()): Promise<{ token: string; id: string }> {
  const p = issueBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '缺少插件 ID、租户或设备名称（设备名称最多 40 个字）');
  if (!cfg.extensionIds.includes(p.data.extensionId)) throw new HttpError(403, 'EXTENSION_NOT_ALLOWED', '这个浏览器插件不在允许列表中');
  const m = await db.membership.findFirst({ where: { tenantId: p.data.tenantId, userId } });
  if (!m) throw notFoundError('租户');
  const token = generateToken();
  const row = await db.deviceToken.create({
    data: {
      tokenHash: hashToken(token),
      tenantId: p.data.tenantId,
      userId,
      deviceLabel: p.data.deviceLabel,
      extensionId: p.data.extensionId,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + DEVICE_TTL_MS),
    },
  });
  return { token, id: row.id };
}

/** Bearer 令牌 → 身份；每次都查成员关系和用户状态，不缓存 */
export async function resolveDeviceToken(db: Db, token: string, now: Date = new Date()): Promise<UserContext> {
  const rows = await db.$queryRaw<Array<{ id: string; tenantId: string; userId: string; lastSeenAt: Date; expiresAt: Date; revokedAt: Date | null }>>`
    SELECT "id", "tenantId", "userId", "lastSeenAt", "expiresAt", "revokedAt" FROM "DeviceToken" WHERE "tokenHash" = ${hashToken(token)} LIMIT 1`;
  const d = rows[0];
  const invalid = () => unauthorized('DEVICE_TOKEN_INVALID', '插件登录已失效，请重新连接');
  if (!d || d.revokedAt || d.expiresAt.getTime() <= now.getTime()) throw invalid();
  const user = await db.user.findUnique({ where: { id: d.userId }, select: { status: true } });
  if (!user || user.status !== 'ACTIVE') throw invalid();
  const m = await db.membership.findFirst({ where: { tenantId: d.tenantId, userId: d.userId }, select: { role: true } });
  if (!m) throw invalid();
  await assertTenantUsable(db, d.tenantId);
  if (now.getTime() - d.lastSeenAt.getTime() >= TOUCH_MS) {
    await db.deviceToken.updateMany({ where: { tenantId: d.tenantId, id: d.id }, data: { lastSeenAt: now, expiresAt: new Date(now.getTime() + DEVICE_TTL_MS) } });
  }
  return { scope: tenantScope(d.tenantId), userId: d.userId, role: m.role, via: 'device', deviceTokenId: d.id };
}

/** 当前用户在当前租户下的设备；OWNER / ADMIN 还能看到其他成员的设备 */
export async function listDevices(db: Db, actor: UserContext) {
  const all = roleCan(actor.role, 'device.revokeOthers');
  const list = await db.deviceToken.findMany({
    where: { tenantId: actor.scope.tenantId, revokedAt: null, expiresAt: { gt: new Date() }, ...(all ? {} : { userId: actor.userId }) },
    orderBy: { lastSeenAt: 'desc' },
  });
  return list.map((d) => ({ id: d.id, userId: d.userId, mine: d.userId === actor.userId, deviceLabel: d.deviceLabel, createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt.toISOString() }));
}

/** 撤销：本人的设备随时可以；其他成员的设备需要 device.revokeOthers（OWNER / ADMIN） */
export async function revokeDevice(db: Db, actor: UserContext, id: string): Promise<void> {
  const d = await db.deviceToken.findFirst({ where: { tenantId: actor.scope.tenantId, id, revokedAt: null } });
  if (!d) throw notFoundError('设备');
  if (d.userId !== actor.userId && !roleCan(actor.role, 'device.revokeOthers')) throw forbiddenError();
  await db.deviceToken.updateMany({ where: { tenantId: actor.scope.tenantId, id }, data: { revokedAt: new Date(), revokedReason: d.userId === actor.userId ? 'SELF' : 'REVOKED_BY_ADMIN' } });
}

/** 停用、注销用户时撤销他的全部设备（跨租户，身份层操作） */
export async function revokeAllDevicesForUser(db: Db | Tx, userId: string, reason: string): Promise<number> {
  return db.$executeRaw`UPDATE "DeviceToken" SET "revokedAt" = now(), "revokedReason" = ${reason} WHERE "userId" = ${userId} AND "revokedAt" IS NULL`;
}
