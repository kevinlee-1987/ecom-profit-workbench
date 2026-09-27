import { requestOtp } from '@pdd-profit/server/auth/signup.js';
import { z } from 'zod';
import { authDeps } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../../lib/http.js';
import { clientIp, withPublic } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({ phone: z.string().min(1).max(20), captchaTicket: z.string().max(4000).optional() });

/** POST /api/auth/otp/send — {phone, captchaTicket?} → 204；太频繁 429，需要人机验证 428（001 contracts/http-api.md） */
export const POST = withPublic(async (request) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '请输入手机号');
  await requestOtp(authDeps(), { phone: p.data.phone, ip: clientIp(request), captchaTicket: p.data.captchaTicket ?? null });
  return new Response(null, { status: 204 });
});
