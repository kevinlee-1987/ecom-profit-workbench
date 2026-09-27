import { buildTemplate } from '@pdd-profit/server/costs/services/template.service.js';
import { costDeps } from '../../../../lib/deps.js';
import { errorResponse, toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/costs/template?storeId=&source=all|missing — 下载预填好的成本模板（004 contracts/http-api.md） */
export async function GET(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const url = new URL(request.url);
  const storeId = url.searchParams.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    const buf = await buildTemplate(costDeps(), who.scope, storeId, url.searchParams.get('source') ?? 'all');
    const name = encodeURIComponent(`成本模板-${new Date().toISOString().slice(0, 10)}.xlsx`);
    return new Response(new Uint8Array(buf), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename*=UTF-8''${name}`,
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    return toResponse(e);
  }
}
