import { selectSyncStores } from '@pdd-profit/server/tenancy/plan-change.js';
import { authDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/sync-selection — {storeIds}：降级后选择保留同步的店铺（只有 OWNER，数量不超过套餐上限） */
export const POST = withUser('store.syncSelection', async (request, who) => {
  const read = await readJsonLimited(request, 16 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await selectSyncStores(authDeps().db, who, read.body));
});
