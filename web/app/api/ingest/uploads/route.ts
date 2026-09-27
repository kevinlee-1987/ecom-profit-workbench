import { handleUpload } from '@pdd-profit/server/ingest/services/upload.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse } from '../../../../lib/http.js';
import { withUploadedFile } from '../../../../lib/multipart.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/ingest/uploads — 插件上传报表（003 contracts/http-api.md） */
export const POST = withUser('ingest.upload', async (request, who) => {
  try {
    const result = await withUploadedFile(request, (fields, file) => handleUpload(ingestDeps(), who.scope, fields, file));
    if (!result) return errorResponse(400, 'VALIDATION', '缺少文件，或请求不是 multipart/form-data');
    const { httpStatus, ...body } = result;
    return Response.json(body, { status: httpStatus });
  } catch (e) {
    return toResponse(e);
  }
});
