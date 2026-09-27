import { requestReparse } from '@pdd-profit/server/ingest/services/reparse.service.js';
import { adminAuth } from '../../../../../lib/admin.js';
import { ingestDeps } from '../../../../../lib/deps.js';
import { errorResponse, toResponse } from '../../../../../lib/http.js';

export const runtime = 'nodejs';

/** POST /api/admin/ingest/reparse — 运营方重新解析（003 contracts/http-api.md）；body 不带 tenantId */
export async function POST(request: Request): Promise<Response> {
  const operator = adminAuth().resolveOperator(request.headers.get('authorization'));
  if (!operator) return errorResponse(401, 'UNAUTHORIZED', '需要运营方身份');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, 'VALIDATION', '请求体不是合法的 JSON');
  }
  try {
    return Response.json(await requestReparse(ingestDeps(), operator, body), { status: 202 });
  } catch (e) {
    return toResponse(e);
  }
}
