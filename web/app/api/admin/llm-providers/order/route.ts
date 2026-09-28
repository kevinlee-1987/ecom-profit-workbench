import { reorderProviders } from '@pdd-profit/server/admin-config/llm-providers.service.js';
import { adminConfigDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withOperator } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** PUT /api/admin/llm-providers/order —— {ids（全部模型的新顺序）, expectedVersion, reason} */
export const PUT = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await reorderProviders(adminConfigDeps(), operatorId, read.body));
});
