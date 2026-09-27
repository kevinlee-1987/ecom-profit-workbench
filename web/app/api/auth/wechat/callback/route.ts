import { clearCookie, readCookie, SESSION_COOKIE, sessionCookie } from '@pdd-profit/server/auth/session.js';
import { WECHAT_BIND_COOKIE, WECHAT_STATE_COOKIE, WECHAT_TTL_SEC, wechatCallback } from '@pdd-profit/server/auth/wechat.js';
import { HttpError } from '@pdd-profit/server/shared/http-error.js';
import { secureCookies, wechatDeps } from '../../../../../lib/deps.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/**
 * GET /api/auth/wechat/callback?code=&state= — 微信授权后回到这里（浏览器跳转，所以出错也跳回页面而不是返回 JSON）：
 * 已绑定 → 登录并进入首页；没绑定 → 暂存 unionid，跳到绑定手机号页；设置里发起的绑定 → 回到账号设置
 */
export const GET = withPublic(async (request) => {
  const q = new URL(request.url).searchParams;
  const secure = secureCookies();
  const headers = new Headers();
  headers.append('set-cookie', clearCookie(WECHAT_STATE_COOKIE, secure));
  const redirect = (to: string) => {
    headers.set('location', to);
    return new Response(null, { status: 302, headers });
  };
  if (!q.get('code')) return redirect('/login?wx_error=CANCELLED');
  try {
    const r = await wechatCallback(wechatDeps(), {
      code: q.get('code') ?? '',
      state: q.get('state') ?? '',
      cookieState: readCookie(request.headers.get('cookie'), WECHAT_STATE_COOKIE),
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    if (r.kind === 'bound') return redirect('/settings/account?wechat=bound');
    if (r.kind === 'bind-phone') {
      headers.append('set-cookie', sessionCookie(WECHAT_BIND_COOKIE, r.bindToken, secure, WECHAT_TTL_SEC));
      return redirect('/login/bind-phone');
    }
    headers.append('set-cookie', sessionCookie(SESSION_COOKIE, r.login.token, secure));
    return redirect('/dashboard');
  } catch (e) {
    if (e instanceof HttpError) return redirect(`/login?wx_error=${encodeURIComponent(e.code)}`);
    throw e;
  }
});
