import { issueLoginLink } from '@pdd-profit/server/auth/one-time-link.js';
import { authDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/login-links — {phone, tenantName?, consentConfirmed: true} → {url}；AUTH_ONE_TIME_LINK_ENABLED 关闭时 404 */
export const POST = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await issueLoginLink(authDeps(), operatorId, read.body), { headers: { 'cache-control': 'no-store' } });
});
