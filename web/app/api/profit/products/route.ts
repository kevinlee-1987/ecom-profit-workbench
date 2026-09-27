import { getProductRank } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/products?storeIds=&from=&to=&basis=&q=&sort=combinedProfit|margin|income&order=&page=&pageSize= */
export const GET = dashboardRoute('products', (ctx) => getProductRank(profitDeps(), ctx));
