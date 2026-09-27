import { recordCollectError } from '@pdd-profit/server/ingest/services/collect-errors.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/extension/collect-errors — 采集错误上报；pageMarker 不合法时静默丢弃，同样返回 204 */
export async function POST(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 16 * 1024);
  if (!read.ok) return read.response;
  try {
    await recordCollectError(ingestDeps(), who.scope, read.body);
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
}
