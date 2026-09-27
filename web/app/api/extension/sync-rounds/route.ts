import { recordSyncRound } from '@pdd-profit/server/ingest/services/collect-errors.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../lib/http.js';
import { resolveIdentity } from '../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/extension/sync-rounds — 每轮同步的结果统计（002 SC-002），按 roundId 幂等 */
export async function POST(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 64 * 1024);
  if (!read.ok) return read.response;
  try {
    await recordSyncRound(ingestDeps(), who.scope, read.body);
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
}
