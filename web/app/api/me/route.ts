import { updateNickname } from '@pdd-profit/server/auth/account.js';
import { listUserTenants } from '@pdd-profit/server/tenancy/tenants.js';
import { authDeps } from '../../../lib/deps.js';
import { readJsonLimited } from '../../../lib/http.js';
import { withSession } from '../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/me — 当前用户、所属租户和当前租户（页面外壳使用）；手机号只返回脱敏值 */
export const GET = withSession(async (_request, s) => {
  const db = authDeps().db;
  const user = await db.user.findUniqueOrThrow({ where: { id: s.userId }, select: { id: true, nickname: true, phoneMasked: true, wechatUnionId: true } });
  const { wechatUnionId, ...rest } = user;
  return Response.json({
    user: { ...rest, wechatBound: wechatUnionId !== null },
    tenants: await listUserTenants(db, s.userId),
    activeTenantId: s.tenantId,
    role: s.role,
  });
});

/** PATCH /api/me — {nickname}（1–30 个字符） */
export const PATCH = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 1024);
  if (!read.ok) return read.response;
  return Response.json(await updateNickname(authDeps().db, s.userId, read.body));
});
