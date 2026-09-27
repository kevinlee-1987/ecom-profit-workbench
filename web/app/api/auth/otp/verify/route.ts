import { SESSION_COOKIE, sessionCookie } from '@pdd-profit/server/auth/session.js';
import { loginWithOtp } from '@pdd-profit/server/auth/signup.js';
import { z } from 'zod';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({
  phone: z.string().min(1).max(20),
  code: z.string().regex(/^\d{6}$/, '验证码是 6 位数字'),
  acceptTerms: z.object({ termsVersion: z.string().max(40), privacyVersion: z.string().max(40) }).optional(),
});

/** POST /api/auth/otp/verify — 验证码登录；新用户必须带 acceptTerms；成功后设置 sid Cookie */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', p.error.issues[0]?.message ?? '参数不正确');
  const r = await loginWithOtp(authDeps(), { ...p.data, acceptTerms: p.data.acceptTerms ?? null, ip: clientIp(request), userAgent: request.headers.get('user-agent') });
  const { token, ...rest } = r;
  return Response.json(rest, { headers: { 'set-cookie': sessionCookie(SESSION_COOKIE, token, secureCookies()) } });
});
