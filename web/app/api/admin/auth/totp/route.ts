import { operatorVerifyTotp } from '@pdd-profit/server/auth/operator-auth.js';
import { OPERATOR_COOKIE, readCookie } from '@pdd-profit/server/auth/session.js';
import { z } from 'zod';
import { authDeps } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/auth/totp — {code}：通过二次验证后 op_sid 才能访问后台 */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 1024);
  if (!read.ok) return read.response;
  const p = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '请输入 6 位验证码');
  const token = readCookie(request.headers.get('cookie'), OPERATOR_COOKIE);
  if (!token) return errorResponse(401, 'UNAUTHORIZED', '请先输入用户名和密码');
  await operatorVerifyTotp(authDeps(), token, p.data.code);
  return new Response(null, { status: 204 });
});
