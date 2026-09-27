import { issueDeviceToken } from '@pdd-profit/server/auth/device-token.js';
import { authDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withSession } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/devices/issue — {extensionId, tenantId, deviceLabel} → {token}，由 connect 页面调用；令牌只返回这一次 */
export const POST = withSession(async (request, s) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const d = authDeps();
  const { token } = await issueDeviceToken(d.db, d.cfg, s.userId, read.body);
  return Response.json({ token }, { headers: { 'cache-control': 'no-store' } });
});
