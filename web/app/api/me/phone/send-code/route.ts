import { sendCodeToCurrentPhone } from '@pdd-profit/server/auth/account.js';
import { authDeps } from '../../../../../lib/deps.js';
import { clientIp, withSession } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/me/phone/send-code — 更换手机号前，给当前手机号发验证码 */
export const POST = withSession(async (request, s) => {
  await sendCodeToCurrentPhone(authDeps(), s.userId, clientIp(request));
  return new Response(null, { status: 204 });
});
