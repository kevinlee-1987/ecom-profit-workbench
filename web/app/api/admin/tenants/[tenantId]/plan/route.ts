import { setPlan } from '@pdd-profit/server/tenancy/plan-change.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../../lib/http.js';
import { withOperator } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** PUT /api/admin/tenants/:tenantId/plan — {planCode, effectiveFrom?, reason}，写审计 */
export const PUT = withOperator<{ params: Promise<{ tenantId: string }> }>(async (request, operatorId, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await setPlan(authDeps().db, operatorId, (await ctx.params).tenantId, read.body));
});
