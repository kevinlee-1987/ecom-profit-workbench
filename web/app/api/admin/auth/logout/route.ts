import { operatorLogout } from '@pdd-profit/server/auth/operator-auth.js';
import { clearCookie, OPERATOR_COOKIE, readCookie } from '@pdd-profit/server/auth/session.js';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/auth/logout — 删除运营方会话 */
export const POST = withPublic(async (request) => {
  const token = readCookie(request.headers.get('cookie'), OPERATOR_COOKIE);
  if (token) await operatorLogout(authDeps().db, token);
  return new Response(null, { status: 204, headers: { 'set-cookie': clearCookie(OPERATOR_COOKIE, secureCookies()) } });
});
