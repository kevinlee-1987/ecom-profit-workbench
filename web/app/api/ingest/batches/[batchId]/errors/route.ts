import { getBatchErrors } from '@pdd-profit/server/ingest/services/status.service.js';
import { ingestDeps } from '../../../../../../lib/deps.js';
import { toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/ingest/batches/:batchId/errors?page= — 行级错误（FR-012） */
export const GET = withUser<{ params: Promise<{ batchId: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { batchId } = await ctx.params;
    const page = Number(new URL(request.url).searchParams.get('page') ?? '1') || 1;
    return Response.json(await getBatchErrors(ingestDeps(), who.scope, batchId, page));
  } catch (e) {
    return toResponse(e);
  }
});
