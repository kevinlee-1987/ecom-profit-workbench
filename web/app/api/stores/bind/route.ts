import { bindStore } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/stores/bind — {platform, platformStoreId, storeName}：200 / 409 BOUND_TO_OTHER_TENANT / 409 TRANSFER_COOLDOWN / 403 PLAN_LIMIT / 429 */
export const POST = withUser('store.bind', async (request, who) => {
  // 店铺归属只能来自插件（在卖家已登录的拼多多后台里读到的店铺 ID）；网页会话提交的 platformStoreId 无法证明归属
  if (who.via === 'session') return errorResponse(403, 'DEVICE_REQUIRED', '请在浏览器插件里绑定店铺（需先登录拼多多商家后台）');
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await bindStore(ingestDeps(), who, read.body));
});
