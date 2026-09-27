import { requestTenantDelete } from '@pdd-profit/server/tenancy/tenant-delete.js';
import { authDeps } from '../../../../../lib/deps.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/tenants/current/delete — 注销当前租户（OWNER）：30 天后永久删除，期间可撤销（FR-017） */
export const POST = withUser('tenant.delete', async (_request, who) => {
  return Response.json(await requestTenantDelete(authDeps().db, who));
});
