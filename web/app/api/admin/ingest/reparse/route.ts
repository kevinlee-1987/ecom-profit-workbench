import { requestReparse } from '@pdd-profit/server/ingest/services/reparse.service.js';
import { ingestDeps } from '../../../../../lib/deps.js';
import { readJsonLimited } from '../../../../../lib/http.js';
import { withOperator } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/admin/ingest/reparse — 运营方重新解析（003 contracts/http-api.md）；body 不带 tenantId */
export const POST = withOperator(async (request, operator) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await requestReparse(ingestDeps(), operator, read.body), { status: 202 });
});
