import { queryOpts } from '@pdd-profit/server/dashboard/access.js';
import { productSkus } from '@pdd-profit/server/profit/services/profit-query.service.js';
import { profitDeps } from '../../../../../../lib/deps.js';
import { requireStoreId } from '../../../../../../lib/dashboard/params.js';
import { dashboardRoute } from '../../../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/products/:productId/skus?storeId=&from=&to=&basis= —— 按 SKU 汇总 */
export const GET = dashboardRoute<{ params: Promise<{ productId: string }> }>('detail', async (ctx, request, routeCtx) => {
  const storeId = requireStoreId(request);
  const { productId } = await routeCtx.params;
  return productSkus(profitDeps(), ctx.tenantScope, { storeId, productId, from: ctx.filter.from, to: ctx.filter.to, dateBasis: ctx.filter.basis }, queryOpts(ctx));
});
