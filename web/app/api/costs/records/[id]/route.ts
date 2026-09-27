import { correct, removeRecord } from '@pdd-profit/server/costs/services/cost-record.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { readJsonLimited, toResponse, unauthorized } from '../../../../../lib/http.js';
import { resolveIdentity } from '../../../../../lib/session.js';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/costs/records/:id — 修正：{unitCost?, effectiveFrom?, expectedVersion} */
export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    const { id } = await ctx.params;
    return Response.json(await correct(costDeps(), who, id, read.body));
  } catch (e) {
    return toResponse(e);
  }
}

/** DELETE /api/costs/records/:id?expectedVersion= */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const who = resolveIdentity(request);
  if (!who) return unauthorized();
  try {
    const { id } = await ctx.params;
    await removeRecord(costDeps(), who, id, Number(new URL(request.url).searchParams.get('expectedVersion')));
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
}
