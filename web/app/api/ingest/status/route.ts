import { getSyncStatus } from '@pdd-profit/server/ingest/services/status.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/ingest/status?storeId= — 各类报表的上次同步时间和结果（插件面板、006 看板） */
export const GET = withUser('dashboard.read', async (request, who) => {
  const storeId = new URL(request.url).searchParams.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    return Response.json(await getSyncStatus(ingestDeps(), who.scope, storeId));
  } catch (e) {
    return toResponse(e);
  }
});
