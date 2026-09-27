import { markNotificationRead } from '@pdd-profit/server/auth/account.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { notFound } from '../../../../../../lib/http.js';
import { withSession } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/me/notifications/:id/read — 标记已读；不是自己能看到的通知返回 404 */
export const POST = withSession<{ params: Promise<{ id: string }> }>(async (_request, s, ctx) => {
  if (!s.tenantId) return notFound();
  await markNotificationRead(authDeps().db, s.tenantId, s.userId, (await ctx.params).id);
  return new Response(null, { status: 204 });
});
