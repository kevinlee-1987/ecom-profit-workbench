import { switchTenant } from '@pdd-profit/server/auth/signup.js';
import { z } from 'zod';
import { authDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/auth/switch-tenant — {tenantId}；必须是本人所属的租户，否则 404 */
export const POST = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = z.object({ tenantId: z.string().min(1).max(64) }).safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '缺少 tenantId');
  await switchTenant(authDeps().db, s, p.data.tenantId);
  return new Response(null, { status: 204 });
});
