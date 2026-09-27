import { changePhone } from '@pdd-profit/server/auth/account.js';
import { clearCookie, SESSION_COOKIE } from '@pdd-profit/server/auth/session.js';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withSession } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/me/phone/change — {oldCode, newPhone, newCode}：新旧号码都验证；成功后删除全部会话，需要重新登录 */
export const POST = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  await changePhone(authDeps(), s.userId, read.body);
  return new Response(null, { status: 204, headers: { 'set-cookie': clearCookie(SESSION_COOKIE, secureCookies()) } });
});
