import { clearCookie, readCookie, SESSION_COOKIE, sessionCookie } from '@pdd-profit/server/auth/session.js';
import { WECHAT_BIND_COOKIE, wechatBindPhone } from '@pdd-profit/server/auth/wechat.js';
import { z } from 'zod';
import { secureCookies, wechatDeps } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({
  phone: z.string().min(1).max(20),
  code: z.string().regex(/^\d{6}$/, '验证码是 6 位数字'),
  acceptTerms: z.object({ termsVersion: z.string().max(40), privacyVersion: z.string().max(40) }).optional(),
});

/** POST /api/auth/wechat/bind-phone — {phone, code, acceptTerms?}：第一次扫码后绑定手机号并登录（US2-1） */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', p.error.issues[0]?.message ?? '参数不正确');
  const { token, ...rest } = await wechatBindPhone(wechatDeps(), {
    ...p.data,
    acceptTerms: p.data.acceptTerms ?? null,
    bindToken: readCookie(request.headers.get('cookie'), WECHAT_BIND_COOKIE),
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });
  const headers = new Headers();
  headers.append('set-cookie', sessionCookie(SESSION_COOKIE, token, secureCookies()));
  headers.append('set-cookie', clearCookie(WECHAT_BIND_COOKIE, secureCookies()));
  return Response.json(rest, { headers });
});
