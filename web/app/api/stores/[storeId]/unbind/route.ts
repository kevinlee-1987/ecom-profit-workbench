import { unbindStore } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/:storeId/unbind — {deleteData}：保留数据则停止同步；删除数据则 30 天后永久删除，期间可撤销 */
export const POST = withUser<{ params: Promise<{ storeId: string }> }>('store.unbind', async (request, who, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const { storeId } = await ctx.params;
  return Response.json(await unbindStore(ingestDeps(), who, storeId, read.body));
});
