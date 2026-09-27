import { putStoreDefault } from '@pdd-profit/server/costs/services/seller-fee.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** PUT /api/seller-fee/store-default — 店铺默认值（三个字段都必填） */
export const PUT = withUser('sellerFee.write', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    return Response.json(await putStoreDefault(costDeps(), who, read.body));
  } catch (e) {
    return toResponse(e);
  }
});
