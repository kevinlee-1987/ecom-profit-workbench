import { listMembers } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../lib/deps.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/tenants/current/members — 成员、待接受的邀请、待确认的所有权转让；手机号脱敏 */
export const GET = withUser('dashboard.read', async (_request, who) => Response.json({ ...(await listMembers(authDeps().db, who.scope)), me: who.userId, myRole: who.role }));
