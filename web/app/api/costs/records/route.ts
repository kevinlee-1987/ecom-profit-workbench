import { listRecords } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/costs/records?storeId=&q=&keyType=&page= — 本店记录 + 共用记录 */
export const GET = withUser('dashboard.read', async (request, who) => {
  const q = new URL(request.url).searchParams;
  const storeId = q.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    return Response.json(await listRecords(costDeps(), who.scope, { storeId, q: q.get('q'), keyType: q.get('keyType'), page: Number(q.get('page') ?? '1') }));
  } catch (e) {
    return toResponse(e);
  }
});
