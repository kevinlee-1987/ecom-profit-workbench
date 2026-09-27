import { requestOwnershipTransfer } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/tenants/current/ownership-transfer — {toUserId}（对方必须是 ADMIN），对方确认后生效 */
export const POST = withUser('owner.transfer', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await requestOwnershipTransfer(authDeps(), who, read.body), { status: 201 });
});
