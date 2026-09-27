import { cancelTenantDelete } from '@pdd-profit/server/tenancy/tenant-delete.js';
import { tenantScope } from '@pdd-profit/server/shared/tenant/scope.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { errorResponse } from '../../../../../../lib/http.js';
import { withSession } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/**
 * POST /api/tenants/current/delete/cancel — 撤销注销（OWNER，到期前）。
 * 待删除的租户不能访问业务接口，所以这里按会话里的当前租户和角色判断（cancelTenantDelete 内部校验所有者）
 */
export const POST = withSession(async (_request, s) => {
  if (!s.tenantId || !s.role) return errorResponse(404, 'NOT_FOUND', '请先选择租户');
  await cancelTenantDelete(authDeps().db, { scope: tenantScope(s.tenantId), userId: s.userId, role: s.role });
  return new Response(null, { status: 204 });
});
