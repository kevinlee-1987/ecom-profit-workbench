import { getOrderTrace } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { profitDeps } from '../../../../../../lib/deps.js';
import { requireStoreId } from '../../../../../../lib/dashboard/params.js';
import { dashboardRoute } from '../../../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/orders/:orderNo/events?storeId= —— 订单追溯：费用来源与状态历史（:orderId 为平台订单号） */
export const GET = dashboardRoute<{ params: Promise<{ orderId: string }> }>('detail', async (ctx, request, routeCtx) =>
  getOrderTrace(profitDeps(), ctx, requireStoreId(request), (await routeCtx.params).orderId),
);
