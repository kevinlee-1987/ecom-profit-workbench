import { sessionCookie } from '@pdd-profit/server/auth/session.js';
import { WECHAT_STATE_COOKIE, WECHAT_TTL_SEC, wechatStart } from '@pdd-profit/server/auth/wechat.js';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { withSession } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/me/wechat/bind — 已登录用户在账号设置里绑定微信：302 到微信扫码页，回调时绑到当前账号 */
export const GET = withSession(async (_request, s) => {
  const { url, state } = await wechatStart(authDeps(), { bindUserId: s.userId });
  return new Response(null, { status: 302, headers: { location: url, 'set-cookie': sessionCookie(WECHAT_STATE_COOKIE, state, secureCookies(), WECHAT_TTL_SEC) } });
});
