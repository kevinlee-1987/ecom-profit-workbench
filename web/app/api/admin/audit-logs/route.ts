import { listAuditLogs } from '@pdd-profit/server/auth/admin.service.js';
import { authDeps } from '../../../../lib/deps.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/admin/audit-logs?tenantId=&action=&from=&to=&page= */
export const GET = withOperator(async (request) => {
  const q = new URL(request.url).searchParams;
  const params: Record<string, string> = {};
  for (const k of ['tenantId', 'action', 'from', 'to', 'page']) {
    const v = q.get(k);
    if (v) params[k] = v;
  }
  return Response.json(await listAuditLogs(authDeps().db, params));
});
