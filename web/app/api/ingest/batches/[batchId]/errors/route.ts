import { getBatchErrors } from '@pdd-profit/server/ingest/services/status.service.js';
import { ingestDeps } from '../../../../../../lib/deps.js';
import { toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/ingest/batches/:batchId/errors?page= — 行级错误（FR-012） */
export async function GET(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { batchId } = await ctx.params;
    const page = Number(new URL(request.url).searchParams.get('page') ?? '1') || 1;
    return Response.json(await getBatchErrors(ingestDeps(), who.scope, batchId, page));
  } catch (e) {
    return toResponse(e);
  }
}
