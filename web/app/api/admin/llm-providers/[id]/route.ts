import { removeProvider, updateProvider } from '@pdd-profit/server/admin-config/llm-providers.service.js';
import { adminConfigDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withOperator } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

/** PUT /api/admin/llm-providers/:id —— 修改；不带 apiKey 时保留原密钥 */
export const PUT = withOperator<Ctx>(async (request, operatorId, ctx) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await updateProvider(adminConfigDeps(), operatorId, (await ctx.params).id, read.body));
});

/** DELETE /api/admin/llm-providers/:id —— 请求体 {expectedVersion, reason, confirmNoProvider?} */
export const DELETE = withOperator<Ctx>(async (request, operatorId, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await removeProvider(adminConfigDeps(), operatorId, (await ctx.params).id, read.body));
});
