import type { Db } from '../shared/db.js';
import { HttpError } from '../shared/http-error.js';
import type { Role } from '../shared/permissions.js';
import { tenantScope, type TenantScope } from '../shared/tenant/scope.js';
import { setActiveTenant, validateSession } from './session.js';

/** 一次请求的身份（001 research R2）：tenantId 只能来自这里 */
export interface UserContext {
  scope: TenantScope;
  userId: string;
  role: Role;
  /** 通过哪种凭证识别：网页会话、插件设备令牌、开发替身 */
  via: 'session' | 'device' | 'dev';
  sessionId?: string;
  deviceTokenId?: string;
}

/** 已登录、但还没有选中租户（例如刚被移出了当前租户）时的身份 */
export interface SessionIdentity {
  userId: string;
  sessionId: string;
  tenantId: string | null;
  role: Role | null;
}

export const unauthorized = (code = 'UNAUTHORIZED', message = '请先登录') => new HttpError(401, code, message);

/**
 * 由会话令牌查出用户和当前租户（001 T010）：每次请求都查 Session、User、Membership，**不做缓存**，
 * 保证移除成员、停用用户、退出登录在下一次请求立即生效（SC-003）。
 * - 用户不是 ACTIVE → 401 USER_DISABLED
 * - 当前租户的成员关系不存在（被移除） → 清空 activeTenantId，401 TENANT_ACCESS_REVOKED
 */
export async function resolveSession(db: Db, token: string | null, now: Date = new Date()): Promise<SessionIdentity> {
  const session = token ? await validateSession(db, token, now) : null;
  if (!session) throw unauthorized();
  const user = await db.user.findUnique({ where: { id: session.userId }, select: { status: true } });
  if (!user || user.status !== 'ACTIVE') throw unauthorized('USER_DISABLED', '账号已停用');
  if (!session.activeTenantId) return { userId: session.userId, sessionId: session.id, tenantId: null, role: null };
  const m = await db.membership.findFirst({ where: { tenantId: session.activeTenantId, userId: session.userId }, select: { role: true } });
  if (!m) {
    await setActiveTenant(db, session.id, null);
    throw unauthorized('TENANT_ACCESS_REVOKED', '你已不是这个租户的成员');
  }
  return { userId: session.userId, sessionId: session.id, tenantId: session.activeTenantId, role: m.role };
}

/** 租户已申请注销（待删除）时，业务接口一律拒绝；撤销注销走会话级接口（001 T057） */
export async function assertTenantUsable(db: Db, tenantId: string): Promise<void> {
  const t = await db.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  if (!t) throw unauthorized('TENANT_ACCESS_REVOKED', '租户不存在');
  if (t.status === 'PENDING_DELETE') throw new HttpError(403, 'TENANT_PENDING_DELETE', '租户已申请注销，数据将被删除；所有者可以在账号菜单中撤销');
}

/** 业务接口：必须选中了租户 */
export async function resolveSessionUser(db: Db, token: string | null, now: Date = new Date()): Promise<UserContext> {
  const s = await resolveSession(db, token, now);
  if (!s.tenantId || !s.role) throw unauthorized('NO_TENANT', '请先选择租户');
  await assertTenantUsable(db, s.tenantId);
  return { scope: tenantScope(s.tenantId), userId: s.userId, role: s.role, via: 'session', sessionId: s.sessionId };
}
