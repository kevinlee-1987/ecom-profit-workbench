import { impact } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/records/:id/impact — 删除前预估受影响的订单数（FR-012） */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { id } = await ctx.params;
    return Response.json(await impact(costDeps(), who.scope, id));
  } catch (e) {
    return toResponse(e);
  }
}
