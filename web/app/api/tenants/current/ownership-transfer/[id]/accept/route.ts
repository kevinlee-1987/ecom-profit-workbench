import { acceptOwnershipTransfer } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../../../lib/deps.js';
import { withUser } from '../../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/tenants/current/ownership-transfer/:id/accept — 被转让的管理员确认，成为 OWNER */
export const POST = withUser<{ params: Promise<{ id: string }> }>(null, async (_request, who, ctx) => {
  await acceptOwnershipTransfer(authDeps(), who, (await ctx.params).id);
  return new Response(null, { status: 204 });
});
