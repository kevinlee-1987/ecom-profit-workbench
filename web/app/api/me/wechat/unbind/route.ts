import { wechatUnbind } from '@pdd-profit/server/auth/wechat.js';
import { authDeps } from '../../../../../lib/deps.js';
import { withSession } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/me/wechat/unbind — 解绑微信（US2-3） */
export const POST = withSession(async (_request, s) => {
  await wechatUnbind(authDeps(), s.userId);
  return new Response(null, { status: 204 });
});
