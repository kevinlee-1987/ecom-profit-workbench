import { getBreakevenView } from '@pdd-profit/server/dashboard/services/breakeven-view.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/breakeven?storeIds=&window=1|7|14|30&sort=estimatedLoss|lossPer100 —— 统计期超出套餐可查看天数时 400 */
export const GET = dashboardRoute('breakeven', (ctx) => getBreakevenView(profitDeps(), ctx));
