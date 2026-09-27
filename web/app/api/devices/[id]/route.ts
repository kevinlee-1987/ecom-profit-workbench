import { revokeDevice } from '@pdd-profit/server/auth/device-token.js';
import { authDeps } from '../../../../lib/deps.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** DELETE /api/devices/:id — 撤销；本人的设备随时可以，别人的需要 OWNER / ADMIN */
export const DELETE = withUser<{ params: Promise<{ id: string }> }>(null, async (_request, who, ctx) => {
  await revokeDevice(authDeps().db, who, (await ctx.params).id);
  return new Response(null, { status: 204 });
});
