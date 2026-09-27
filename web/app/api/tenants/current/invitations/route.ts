import { invite } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/tenants/current/invitations — {phone, role: ADMIN | VIEWER}，7 天有效 */
export const POST = withUser('member.invite', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await invite(authDeps(), who, read.body), { status: 201 });
});
