import { reprice } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../lib/session.js';

export const runtime = 'nodejs';

/** POST /api/costs/records/reprice — 调价：新建一条成本记录 */
export async function POST(request: Request): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    return Response.json(await reprice(costDeps(), who, read.body), { status: 201 });
  } catch (e) {
    return toResponse(e);
  }
}
