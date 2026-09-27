import { updateNickname } from '@pdd-profit/server/auth/account.js';
import { listUserTenants } from '@pdd-profit/server/tenancy/tenants.js';
import { authDeps } from '../../../lib/deps.js';
import { readJsonLimited } from '../../../lib/http.js';
import { withSession } from '../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/me — 当前用户、所属租户、当前租户及其是否待删除（页面外壳使用）；手机号只返回脱敏值 */
export const GET = withSession(async (_request, s) => {
  const db = authDeps().db;
  const user = await db.user.findUniqueOrThrow({ where: { id: s.userId }, select: { id: true, nickname: true, phoneMasked: true, wechatUnionId: true } });
  const { wechatUnionId, ...rest } = user;
  const active = s.tenantId ? await db.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true, deleteAfter: true } }) : null;
  return Response.json({
    user: { ...rest, wechatBound: wechatUnionId !== null },
    tenants: await listUserTenants(db, s.userId),
    activeTenantId: s.tenantId,
    role: s.role,
    // 当前租户已申请注销时，页面顶部提示并让所有者撤销（T057）
    pendingDeleteAfter: active?.status === 'PENDING_DELETE' ? (active.deleteAfter?.toISOString() ?? null) : null,
  });
});

/** PATCH /api/me — {nickname}（1–30 个字符） */
export const PATCH = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 1024);
  if (!read.ok) return read.response;
  return Response.json(await updateNickname(authDeps().db, s.userId, read.body));
});
