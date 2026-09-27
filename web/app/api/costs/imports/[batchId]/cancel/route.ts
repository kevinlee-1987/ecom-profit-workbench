import { cancelImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../../../lib/deps.js';
import { toResponse } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/costs/imports/:batchId/cancel — 取消导入 */
export const POST = withUser<{ params: Promise<{ batchId: string }> }>('cost.write', async (request, who, ctx) => {
  try {
    const { batchId } = await ctx.params;
    return Response.json(await cancelImport(costDeps(), who, batchId));
  } catch (e) {
    return toResponse(e);
  }
});
