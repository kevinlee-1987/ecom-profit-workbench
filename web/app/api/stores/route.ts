import { listStores } from '@pdd-profit/server/tenancy/store.js';
import { ingestDeps } from '../../../lib/deps.js';
import { withUser } from '../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/stores — 当前租户的店铺（ACTIVE、UNBOUND、PENDING_DELETE，带 syncEnabled）；插件可用设备令牌调用 */
export const GET = withUser('dashboard.read', async (_request, who) => Response.json({ items: await listStores(ingestDeps().db, who.scope) }));
