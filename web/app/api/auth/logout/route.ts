import { clearCookie, revokeSession, SESSION_COOKIE } from '@pdd-profit/server/auth/session.js';
import { authDeps, secureCookies } from '../../../../lib/deps.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/auth/logout — 删除当前会话 */
export const POST = withSession(async (_request, s) => {
  await revokeSession(authDeps().db, s.token);
  return new Response(null, { status: 204, headers: { 'set-cookie': clearCookie(SESSION_COOKIE, secureCookies()) } });
});
