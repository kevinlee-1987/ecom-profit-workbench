import { sessionCookie } from '@pdd-profit/server/auth/session.js';
import { WECHAT_STATE_COOKIE, WECHAT_TTL_SEC, wechatStart } from '@pdd-profit/server/auth/wechat.js';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/auth/wechat/start — 302 到微信扫码页；state 同时写入 Cookie；AUTH_WECHAT_ENABLED = false 时 404 */
export const GET = withPublic(async () => {
  const { url, state } = await wechatStart(authDeps());
  return new Response(null, { status: 302, headers: { location: url, 'set-cookie': sessionCookie(WECHAT_STATE_COOKIE, state, secureCookies(), WECHAT_TTL_SEC) } });
});
