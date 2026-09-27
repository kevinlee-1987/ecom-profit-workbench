import { impact } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/costs/records/:id/impact — 删除前预估受影响的订单数（FR-012） */
export const GET = withUser<{ params: Promise<{ id: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { id } = await ctx.params;
    return Response.json(await impact(costDeps(), who.scope, id));
  } catch (e) {
    return toResponse(e);
  }
});
