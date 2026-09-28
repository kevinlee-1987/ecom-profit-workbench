import { updatePlan } from '@pdd-profit/server/admin-config/plans.service.js';
import { adminConfigDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withOperator } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** PUT /api/admin/plans/:code —— {name, limits, expectedVersion, reason, dryRun?}；dryRun 只返回将超出新店铺上限的租户数 */
export const PUT = withOperator<{ params: Promise<{ code: string }> }>(async (request, operatorId, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await updatePlan(adminConfigDeps().db, operatorId, (await ctx.params).code, read.body));
});
