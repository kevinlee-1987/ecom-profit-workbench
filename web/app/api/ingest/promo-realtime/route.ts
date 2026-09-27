import { PROMO_REALTIME_MAX_BYTES, savePromoRealtime } from '@pdd-profit/server/ingest/services/promo-realtime.service.js';
import { ingestDeps } from '../../../../lib/deps.js';
import { readJsonLimited, toResponse } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/ingest/promo-realtime — 实时推广快照（002 contracts/server-api.md）；只供看板展示 */
export const POST = withUser('ingest.upload', async (request, who) => {
  const read = await readJsonLimited(request, PROMO_REALTIME_MAX_BYTES);
  if (!read.ok) return read.response;
  try {
    await savePromoRealtime(ingestDeps(), who.scope, read.body);
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
});
