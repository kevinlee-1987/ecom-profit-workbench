import { renameTenant } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** PATCH /api/tenants/current — {name}：修改租户名称（OWNER / ADMIN） */
export const PATCH = withUser('tenant.rename', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await renameTenant(authDeps(), who, read.body));
});
