import { handleUpload } from '@pdd-profit/server/ingest/services/upload.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse, unauthorized } from '../../../../lib/http.js';
import { withUploadedFile } from '../../../../lib/multipart.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/ingest/uploads — 插件上传报表（003 contracts/http-api.md） */
export async function POST(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const result = await withUploadedFile(request, (fields, file) => handleUpload(ingestDeps(), who.scope, fields, file));
    if (!result) return errorResponse(400, 'VALIDATION', '缺少文件，或请求不是 multipart/form-data');
    const { httpStatus, ...body } = result;
    return Response.json(body, { status: httpStatus });
  } catch (e) {
    return toResponse(e);
  }
}
