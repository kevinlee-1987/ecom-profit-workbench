import { changeRole, removeMember } from '@pdd-profit/server/tenancy/membership.js';
import { authDeps } from '../../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../../lib/http.js';
import { withUser } from '../../../../../../lib/route-context.js';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ userId: string }> };

/** PATCH /api/tenants/current/members/:userId — {role}（只有 OWNER；不能改 OWNER 自己的角色） */
export const PATCH = withUser<Ctx>('member.roleChange', async (request, who, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  await changeRole(authDeps(), who, (await ctx.params).userId, read.body);
  return new Response(null, { status: 204 });
});

/** DELETE /api/tenants/current/members/:userId — 移除成员（ADMIN 不能移除 OWNER 和其他 ADMIN） */
export const DELETE = withUser<Ctx>('member.remove', async (_request, who, ctx) => {
  await removeMember(authDeps(), who, (await ctx.params).userId);
  return new Response(null, { status: 204 });
});
