import { listImportRows } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/imports/:batchId/rows?action=&page= — 预览行 */
export async function GET(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { batchId } = await ctx.params;
    const q = new URL(request.url).searchParams;
    return Response.json(await listImportRows(costDeps(), who.scope, batchId, q.get('action'), Number(q.get('page') ?? '1')));
  } catch (e) {
    return toResponse(e);
  }
}
