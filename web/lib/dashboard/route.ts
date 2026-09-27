import { openDashboard, rebuildingStoreIds, type DashboardContext } from '@pdd-profit/server/dashboard/access.js';
import type { DashboardView } from '@pdd-profit/server/dashboard/types.js';
import { profitDeps } from '../deps.js';
import { errorResponse } from '../http.js';
import { withUser } from '../route-context.js';

/**
 * 看板读接口的统一包装（006 T018，contracts/dashboard-api.md 第 1 节）：
 * 身份（withUser + dashboard.read）→ 筛选条件 → 店铺鉴权 → RunSnapshot → 查询服务。
 * 参数非法返回 400；店铺不属于本租户返回 404；响应统一带 rebuildingStoreIds、visibleFrom、clampedFrom。
 * 金额、比率都是查询服务给出的字符串；租户只来自会话，请求里的 tenantId 参数被忽略。只导出 GET。
 */
export function dashboardRoute<C = unknown>(
  view: DashboardView | ((params: URLSearchParams) => DashboardView | null),
  handler: (ctx: DashboardContext, request: Request, routeCtx: C) => Promise<unknown>,
) {
  return withUser<C>('dashboard.read', async (request, who, routeCtx) => {
    const params = normalizeParams(new URL(request.url).searchParams);
    const v = typeof view === 'function' ? view(params) : view;
    if (!v) return errorResponse(400, 'VALIDATION', '参数不正确');
    const ctx = await openDashboard(profitDeps(), who, params, { view: v });
    if (ctx.errors.length > 0) return errorResponse(400, 'VALIDATION', ctx.errors.join('；'));
    const body = await handler(ctx, request, routeCtx);
    if (body instanceof Response) return body;
    return Response.json({ ...(body as object), rebuildingStoreIds: rebuildingStoreIds(ctx.runs), visibleFrom: ctx.visible.visibleFrom, clampedFrom: ctx.clampedFrom });
  });
}

/** 005 接口用 storeIds / storeId，看板页面用 stores；统一成 stores */
export function normalizeParams(p: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(p);
  out.delete('tenantId');
  if (!out.has('stores')) {
    const ids = out.getAll('storeIds').flatMap((s) => s.split(',')).concat(out.getAll('storeId')).filter(Boolean);
    if (ids.length > 0) out.set('stores', ids.join(','));
  }
  return out;
}
