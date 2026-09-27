import { getSellerFee } from '@pdd-profit/server/costs/services/seller-fee.service.js';
import { costDeps } from '../../../lib/deps.js';
import { errorResponse, toResponse, unauthorized } from '../../../lib/http.js';
import { resolveIdentity } from '../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/seller-fee?storeId= — {configured, storeDefault, overrides, history} */
export async function GET(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const storeId = new URL(request.url).searchParams.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    return Response.json(await getSellerFee(costDeps(), who.scope, storeId));
  } catch (e) {
    return toResponse(e);
  }
}
