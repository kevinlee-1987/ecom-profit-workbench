import { operatorLogin } from '@pdd-profit/server/auth/operator-auth.js';
import { OPERATOR_COOKIE, sessionCookie } from '@pdd-profit/server/auth/session.js';
import { z } from 'zod';
import { authDeps, secureCookies } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/auth/login — {username, password} → 设置待二次验证的 op_sid，返回 {totpRequired: true} */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) }).safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '请输入用户名和密码');
  const { token } = await operatorLogin(authDeps(), p.data.username, p.data.password, clientIp(request));
  return Response.json({ totpRequired: true }, { headers: { 'set-cookie': sessionCookie(OPERATOR_COOKIE, token, secureCookies(), 12 * 3600) } });
});
