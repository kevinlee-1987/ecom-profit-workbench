import { revokeInvitation } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** DELETE /api/tenants/current/invitations/:id — 撤销邀请 */
export const DELETE = withUser<{ params: Promise<{ id: string }> }>('member.invite', async (_request, who, ctx) => {
  await revokeInvitation(authDeps(), who, (await ctx.params).id);
  return new Response(null, { status: 204 });
});
