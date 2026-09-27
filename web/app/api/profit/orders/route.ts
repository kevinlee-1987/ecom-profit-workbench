import { queryOpts } from '@pdd-profit/server/dashboard/access.js';
import { orders } from '@pdd-profit/server/profit/services/profit-query.service.js';
import { profitDeps } from '../../../../lib/deps.js';
import { optionalParam, requireStoreId } from '../../../../lib/dashboard/params.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

const STATUSES = ['ESTIMATED', 'PENDING_SETTLEMENT', 'ACTUAL', 'REVERSED'] as const;

/** GET /api/profit/orders?storeId=&from=&to=&productId=&skuId=&status=&costMissing=&page=&pageSize= */
export const GET = dashboardRoute('detail', (ctx, request) => {
  const status = optionalParam(request, 'status');
  const costMissing = optionalParam(request, 'costMissing');
  return orders(
    profitDeps(),
    ctx.tenantScope,
    {
      storeId: requireStoreId(request),
      from: ctx.filter.from,
      to: ctx.filter.to,
      page: ctx.filter.page,
      pageSize: ctx.filter.pageSize,
      ...(optionalParam(request, 'productId') ? { productId: optionalParam(request, 'productId') } : {}),
      ...(optionalParam(request, 'skuId') ? { skuId: optionalParam(request, 'skuId') } : {}),
      ...(status && (STATUSES as readonly string[]).includes(status) ? { status: status as (typeof STATUSES)[number] } : {}),
      ...(costMissing === 'true' || costMissing === 'false' ? { costMissing: costMissing === 'true' } : {}),
    },
    queryOpts(ctx),
  );
});
