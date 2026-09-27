import { exportView } from '@pdd-profit/server/dashboard/services/export.js';
import type { DashboardView } from '@pdd-profit/server/dashboard/types.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** 导出 view → 解析筛选条件时用的看板（决定排序白名单等） */
const VIEWS: Record<string, DashboardView> = { overview: 'overview', products: 'products', 'loss-plans': 'breakeven' };

/**
 * GET /api/dashboard/export?view=overview|products|loss-plans&...（其余参数与对应看板相同）
 * 成功返回 xlsx 下载；超过 2 万行 413 EXPORT_TOO_LARGE；未知 view 400。
 */
export const GET = dashboardRoute(
  (p) => VIEWS[p.get('view') ?? ''] ?? null,
  async (ctx, request) => {
    const { fileName, body } = await exportView(profitDeps(), ctx, new URL(request.url).searchParams.get('view') ?? '');
    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'cache-control': 'no-store',
      },
    });
  },
);
