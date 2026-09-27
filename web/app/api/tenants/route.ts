import { createTenant } from '@pdd-profit/server/auth/signup.js';
import { z } from 'zod';
import { authDeps } from '../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../lib/http.js';
import { withSession } from '../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/tenants — {name}：新建租户，本人成为 OWNER 并切换过去；已拥有 5 个时 409 TENANT_LIMIT */
export const POST = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = z.object({ name: z.string().trim().min(1).max(40) }).safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '租户名称 1–40 个字');
  return Response.json(await createTenant(authDeps(), s, p.data.name), { status: 201 });
});
