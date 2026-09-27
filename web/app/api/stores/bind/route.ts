import { bindStore } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/bind — {platform, platformStoreId, storeName}：200 / 409 BOUND_TO_OTHER_TENANT / 409 TRANSFER_COOLDOWN / 403 PLAN_LIMIT / 429 */
export const POST = withUser('store.bind', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await bindStore(ingestDeps(), who, read.body));
});
