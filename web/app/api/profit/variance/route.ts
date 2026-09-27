import { queryOpts } from '@pdd-profit/server/dashboard/access.js';
import { variance } from '@pdd-profit/server/profit/services/profit-query.service.js';
import { profitDeps } from '../../../../lib/deps.js';
import { requireStoreId } from '../../../../lib/dashboard/params.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/variance?storeId=&from=&to= —— 预估与实际差异（005 原样） */
export const GET = dashboardRoute('detail', (ctx, request) =>
  variance(profitDeps(), ctx.tenantScope, { storeId: requireStoreId(request), from: ctx.filter.from, to: ctx.filter.to }, queryOpts(ctx)),
);
