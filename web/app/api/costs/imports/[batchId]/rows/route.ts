import { listImportRows } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/costs/imports/:batchId/rows?action=&page= — 预览行 */
export const GET = withUser<{ params: Promise<{ batchId: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { batchId } = await ctx.params;
    const q = new URL(request.url).searchParams;
    return Response.json(await listImportRows(costDeps(), who.scope, batchId, q.get('action'), Number(q.get('page') ?? '1')));
  } catch (e) {
    return toResponse(e);
  }
});
