import { getStoresOverview } from '@pdd-profit/server/dashboard/services/stores-overview.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/dashboard/stores-overview?storeIds=&from=&to=&basis=&window=&sort=&order= —— 多店汇总（data-model C7） */
export const GET = dashboardRoute('stores', (ctx) => getStoresOverview(profitDeps(), ctx));
