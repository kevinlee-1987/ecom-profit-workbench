import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { profitDeps } from '../../../../lib/deps.js';
import { dashboardRoute } from '../../../../lib/dashboard/route.js';

export const runtime = 'nodejs';

/** GET /api/dashboard/alerts?storeIds=&from=&to= —— 数据可信度提示（data-model C3） */
export const GET = dashboardRoute('alerts', (ctx) => collectAlerts(profitDeps(), ctx));
