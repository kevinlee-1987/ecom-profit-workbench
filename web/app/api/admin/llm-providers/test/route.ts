import { testConnection } from '@pdd-profit/server/admin-config/llm-providers.service.js';
import { adminConfigDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withOperator } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/llm-providers/test —— {id} 或 {draft: {baseUrl, model, apiKey?, id?}} → {ok, ms, error?}；每位运营方每分钟 10 次 */
export const POST = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await testConnection(adminConfigDeps(), operatorId, read.body));
});
