import { getExtensionConfig } from '@pdd-profit/server/ingest/services/extension-config.service.js';
import { toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/extension/config — 插件远程配置（002 contracts/server-api.md） */
export const GET = withUser(null, async () => {
  try {
    return Response.json(getExtensionConfig());
  } catch (e) {
    return toResponse(e);
  }
});
