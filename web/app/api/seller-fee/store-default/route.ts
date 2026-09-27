import { putStoreDefault } from '@pdd-profit/server/costs/services/seller-fee.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** PUT /api/seller-fee/store-default — 店铺默认值（三个字段都必填） */
export async function PUT(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    return Response.json(await putStoreDefault(costDeps(), who, read.body));
  } catch (e) {
    return toResponse(e);
  }
}
