import { confirmImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { readJsonLimited, toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/costs/imports/:batchId/confirm — 确认导入，body {mode: "ALL_VALID_ROWS"} → 202 */
export const POST = withUser<{ params: Promise<{ batchId: string }> }>('cost.write', async (request, who, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    const { batchId } = await ctx.params;
    return Response.json(await confirmImport(costDeps(), who, batchId, read.body), { status: 202 });
  } catch (e) {
    return toResponse(e);
  }
});
