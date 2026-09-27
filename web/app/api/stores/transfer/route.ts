import { transferStore } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/transfer — {platform, platformStoreId, confirm: true}：确认转移到当前租户 */
export const POST = withUser('store.transfer', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await transferStore(ingestDeps(), who, read.body));
});
