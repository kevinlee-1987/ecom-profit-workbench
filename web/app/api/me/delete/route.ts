import { deleteAccount } from '@pdd-profit/server/auth/account.js';
import { clearCookie, SESSION_COOKIE } from '@pdd-profit/server/auth/session.js';
import { authDeps, secureCookies } from '../../../../lib/deps.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/me/delete — 注销账号；本人是某个租户的所有者时 409 OWNS_TENANT */
export const POST = withSession(async (_request, s) => {
  await deleteAccount(authDeps().db, s.userId);
  return new Response(null, { status: 204, headers: { 'set-cookie': clearCookie(SESSION_COOKIE, secureCookies()) } });
});
