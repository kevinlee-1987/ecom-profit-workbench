import { cancelImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/costs/imports/:batchId/cancel — 取消导入 */
export async function POST(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { batchId } = await ctx.params;
    return Response.json(await cancelImport(costDeps(), who, batchId));
  } catch (e) {
    return toResponse(e);
  }
}
