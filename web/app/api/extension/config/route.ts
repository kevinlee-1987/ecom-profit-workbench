import { getExtensionConfig } from '@pdd-profit/server/ingest/services/extension-config.service.js';
import { toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** GET /api/extension/config — 插件远程配置（002 contracts/server-api.md） */
export async function GET(request: Request): Promise<Response> {
  if (!resolveIdentity(request)) return unauthorized();
  try {
    return Response.json(getExtensionConfig());
  } catch (e) {
    return toResponse(e);
  }
}
