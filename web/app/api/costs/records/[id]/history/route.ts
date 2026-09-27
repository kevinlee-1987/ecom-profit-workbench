import { history } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/costs/records/:id/history — 同键同范围下的全部记录和变更历史 */
export const GET = withUser<{ params: Promise<{ id: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { id } = await ctx.params;
    return Response.json(await history(costDeps(), who.scope, id));
  } catch (e) {
    return toResponse(e);
  }
});
