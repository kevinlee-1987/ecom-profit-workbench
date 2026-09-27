import { queryOpts } from '@pdd-profit/server/dashboard/access.js';
import { summary } from '@pdd-profit/server/profit/services/profit-query.service.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/profit/summary?storeIds=&from=&to=&dateBasis|basis=&granularity= （005 contracts/profit-api.md + 006 扩充） */
export const GET = dashboardRoute('overview', (ctx) =>
  summary(profitDeps(), ctx.tenantScope, { storeIds: ctx.scope.storeIds, from: ctx.filter.from, to: ctx.filter.to, dateBasis: ctx.filter.basis, granularity: ctx.filter.granularity }, queryOpts(ctx)),
);
