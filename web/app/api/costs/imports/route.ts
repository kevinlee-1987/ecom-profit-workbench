import { uploadImport } from '@pdd-profit/server/costs/services/import.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse, unauthorized } from '../../../../lib/http.js';
import { withUploadedFile } from '../../../../lib/multipart.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/costs/imports — 上传成本表（multipart：storeId、sheet?、file），返回 202 {batchId} */
export async function POST(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const result = await withUploadedFile(request, (fields, file) => uploadImport(costDeps(), who, fields, file));
    if (!result) return errorResponse(400, 'VALIDATION', '缺少文件，或请求不是 multipart/form-data（字段要放在文件前面）');
    return Response.json(result, { status: 202 });
  } catch (e) {
    return toResponse(e);
  }
}
