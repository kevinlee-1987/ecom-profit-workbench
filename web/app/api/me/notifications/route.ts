import { listNotifications } from '@pdd-profit/server/auth/account.js';
import { authDeps } from '../../../../lib/deps.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/me/notifications — 当前租户中发给本人或全体成员的通知 */
export const GET = withSession(async (_request, s) => {
  if (!s.tenantId) return Response.json({ items: [], unread: 0 });
  return Response.json(await listNotifications(authDeps().db, s.tenantId, s.userId));
});
