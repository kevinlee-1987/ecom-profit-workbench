import { listMissing } from '@pdd-profit/server/costs/services/missing.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/missing?storeId=&from=&to= — 缺成本的 SKU，按成交额从高到低 */
export async function GET(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const q = new URL(request.url).searchParams;
  const storeId = q.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    return Response.json(await listMissing(costDeps(), who.scope, storeId, q.get('from'), q.get('to')));
  } catch (e) {
    return toResponse(e);
  }
}
