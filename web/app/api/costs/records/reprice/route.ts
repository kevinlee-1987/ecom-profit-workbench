import { reprice } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { readJsonLimited, toResponse } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/costs/records/reprice — 调价：新建一条成本记录 */
export const POST = withUser('cost.write', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    return Response.json(await reprice(costDeps(), who, read.body), { status: 201 });
  } catch (e) {
    return toResponse(e);
  }
});
