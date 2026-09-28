import { listPlans } from '@pdd-profit/server/admin-config/plans.service.js';
import { adminConfigDeps } from '../../../../lib/deps.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/admin/plans —— {version, items: [{code, name, limits, tenantCount}]}（008 contracts/admin-api.md 第 2 节） */
export const GET = withOperator(async () => Response.json(await listPlans(adminConfigDeps().db)));
