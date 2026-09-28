import { createProvider, listProviders } from '@pdd-profit/server/admin-config/llm-providers.service.js';
import { adminConfigDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/admin/llm-providers —— {source, version, items（脱敏）, env}（008 contracts/admin-api.md 第 1 节） */
export const GET = withOperator(async () => Response.json(await listProviders(adminConfigDeps())));

/** POST /api/admin/llm-providers —— 新增：{name, baseUrl, model, apiKey, enabled, expectedVersion, reason, confirmNoProvider?} */
export const POST = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 8 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await createProvider(adminConfigDeps(), operatorId, read.body));
});
