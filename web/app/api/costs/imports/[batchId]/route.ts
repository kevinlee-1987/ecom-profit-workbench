import { getImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/imports/:batchId — 导入批次状态 */
export async function GET(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { batchId } = await ctx.params;
    return Response.json(await getImport(costDeps(), who.scope, batchId));
  } catch (e) {
    return toResponse(e);
  }
}
