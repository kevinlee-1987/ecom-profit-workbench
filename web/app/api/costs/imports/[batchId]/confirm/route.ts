import { confirmImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/costs/imports/:batchId/confirm — 确认导入，body {mode: "ALL_VALID_ROWS"} → 202 */
export async function POST(request: Request, ctx: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    const { batchId } = await ctx.params;
    return Response.json(await confirmImport(costDeps(), who, batchId, read.body), { status: 202 });
  } catch (e) {
    return toResponse(e);
  }
}
