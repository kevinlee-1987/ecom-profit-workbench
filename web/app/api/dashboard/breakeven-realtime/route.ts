import { todayRealtime } from '@pdd-profit/server/dashboard/repo/promo-realtime.repo.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/dashboard/breakeven-realtime?storeIds= —— 今天的推广实时快照，只用于展示，不参与任何合计（FR-010） */
export const GET = dashboardRoute('breakeven', async (ctx) => ({ items: await todayRealtime(profitDeps().db, ctx.tenantScope, ctx.scope.storeIds, ctx.now) }));
