import { setUserStatus } from '@pdd-profit/server/auth/admin.service.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../../lib/http.js';
import { withOperator } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/users/:userId/enable — {reason}：重新启用，写审计 */
export const POST = withOperator<{ params: Promise<{ userId: string }> }>(async (request, operatorId, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  await setUserStatus(authDeps().db, operatorId, (await ctx.params).userId, true, read.body);
  return new Response(null, { status: 204 });
});
