import { listTenantsForOperator } from '@pdd-profit/server/auth/admin.service.js';
import { authDeps } from '../../../../lib/deps.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/admin/tenants?q=&page= — 租户列表：名称、所有者脱敏手机号、套餐、店铺数、创建时间；不含经营数据 */
export const GET = withOperator(async (request) => {
  const q = new URL(request.url).searchParams;
  return Response.json(await listTenantsForOperator(authDeps().db, { q: q.get('q'), page: Number(q.get('page') ?? '1') }));
});
