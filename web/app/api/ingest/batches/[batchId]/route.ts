import { getBatch } from '@pdd-profit/server/ingest/services/status.service.js';
import { ingestDeps } from '../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/ingest/batches/:batchId — 批次状态与卖家提示（插件轮询） */
export async function GET(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { batchId } = await ctx.params;
    return Response.json(await getBatch(ingestDeps(), who.scope, batchId));
  } catch (e) {
    return toResponse(e);
  }
}
