import { recordSyncRound } from '@pdd-profit/server/ingest/services/collect-errors.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/extension/sync-rounds — 每轮同步的结果统计（002 SC-002），按 roundId 幂等 */
export const POST = withUser(null, async (request, who) => {
  const read = await readJsonLimited(request, 64 * 1024);
  if (!read.ok) return read.response;
  try {
    await recordSyncRound(ingestDeps(), who.scope, read.body);
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
});
