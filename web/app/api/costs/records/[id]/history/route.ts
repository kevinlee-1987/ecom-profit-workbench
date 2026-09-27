import { history } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/records/:id/history — 同键同范围下的全部记录和变更历史 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { id } = await ctx.params;
    return Response.json(await history(costDeps(), who.scope, id));
  } catch (e) {
    return toResponse(e);
  }
}
