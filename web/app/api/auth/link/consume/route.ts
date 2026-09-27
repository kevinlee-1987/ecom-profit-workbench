import { consumeLoginLink } from '@pdd-profit/server/auth/one-time-link.js';
import { SESSION_COOKIE, sessionCookie } from '@pdd-profit/server/auth/session.js';
import { z } from 'zod';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({ t: z.string().min(1).max(200), acceptTerms: z.object({ termsVersion: z.string().max(40), privacyVersion: z.string().max(40) }).optional() });

/** POST /api/auth/link/consume — {t, acceptTerms}：用户本人同意协议后使用一次性登录链接 */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '链接不完整');
  const r = await consumeLoginLink(authDeps(), { token: p.data.t, acceptTerms: p.data.acceptTerms ?? null, ip: clientIp(request), userAgent: request.headers.get('user-agent') });
  const { token, ...rest } = r;
  return Response.json(rest, { headers: { 'set-cookie': sessionCookie(SESSION_COOKIE, token, secureCookies()) } });
});
