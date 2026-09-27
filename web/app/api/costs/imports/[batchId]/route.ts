import { getImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { toResponse } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/costs/imports/:batchId — 导入批次状态 */
export const GET = withUser<{ params: Promise<{ batchId: string }> }>('dashboard.read', async (request, who, ctx) => {
  try {
    const { batchId } = await ctx.params;
    return Response.json(await getImport(costDeps(), who.scope, batchId));
  } catch (e) {
    return toResponse(e);
  }
});
