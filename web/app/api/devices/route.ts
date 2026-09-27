import { listDevices } from '@pdd-profit/server/auth/device-token.js';
import { authDeps } from '../../../lib/deps.js';
import { withUser } from '../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/devices — 当前租户下已连接的插件（OWNER / ADMIN 能看到全部成员的） */
export const GET = withUser('dashboard.read', async (_request, who) => Response.json({ items: await listDevices(authDeps().db, who) }));
