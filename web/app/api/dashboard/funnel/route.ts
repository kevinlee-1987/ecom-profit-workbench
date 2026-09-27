import { getFunnelView } from '@pdd-profit/server/dashboard/services/funnel.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/dashboard/funnel?storeIds=&from=&to=&sort=visitors|payConv|combinedProfit|margin&order=&page=&pageSize= */
export const GET = dashboardRoute('funnel', (ctx) => getFunnelView(profitDeps(), ctx));
