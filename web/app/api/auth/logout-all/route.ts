import { clearCookie, revokeAllForUser, SESSION_COOKIE } from '@pdd-profit/server/auth/session.js';
import { authDeps, secureCookies } from '../../../../lib/deps.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/auth/logout-all — 删除当前用户的全部会话（退出所有设备） */
export const POST = withSession(async (_request, s) => {
  await revokeAllForUser(authDeps().db, s.userId);
  return new Response(null, { status: 204, headers: { 'set-cookie': clearCookie(SESSION_COOKIE, secureCookies()) } });
});
