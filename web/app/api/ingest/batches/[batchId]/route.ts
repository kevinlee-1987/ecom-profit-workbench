import { getBatch } from '@pdd-profit/server/ingest/services/status.service.js';
import { ingestDeps } from '../../../../../lib/deps.js';
import { toResponse } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/ingest/batches/:batchId — 批次状态与卖家提示（插件轮询） */
export const GET = withUser<{ params: Promise<{ batchId: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { batchId } = await ctx.params;
    return Response.json(await getBatch(ingestDeps(), who.scope, batchId));
  } catch (e) {
    return toResponse(e);
  }
});
