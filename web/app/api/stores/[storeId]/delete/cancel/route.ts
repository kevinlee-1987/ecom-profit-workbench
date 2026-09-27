import { cancelStoreDelete } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../../../../lib/deps.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/:storeId/delete/cancel — 30 天内撤销删除，店铺恢复为已解绑 */
export const POST = withUser<{ params: Promise<{ storeId: string }> }>('store.unbind', async (_request, who, ctx) => {
  const { storeId } = await ctx.params;
  return Response.json(await cancelStoreDelete(ingestDeps(), who, storeId));
});
