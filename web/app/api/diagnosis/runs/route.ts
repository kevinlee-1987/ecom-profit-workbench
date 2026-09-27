import { listRunsView } from '@pdd-profit/server/diagnosis/services/query.service.js';
import { startRun } from '@pdd-profit/server/diagnosis/services/run.service.js';
import { z } from 'zod';
import { diagnosisDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

const startBody = z.object({ storeIds: z.union([z.literal('all'), z.array(z.string().min(1).max(64)).min(1).max(20)]).default('all'), days: z.union([z.literal(7), z.literal(30)]).default(7) });

/**
 * POST /api/diagnosis/runs —— {storeIds: [...] | "all", days: 7 | 30}
 * 202 {runId, status: QUEUED}；已有进行中的体检 200 {runId, status, existing: true}（不扣次数）；次数用完 429（带 resetAt）
 */
export const POST = withUser('aiDiagnosis.run', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = startBody.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '请选择店铺，统计期为 7 天或 30 天');
  const r = await startRun(diagnosisDeps(), who.scope, { ...p.data, trigger: 'MANUAL', requestedBy: who.userId });
  return r.existing ? Response.json({ runId: r.runId, status: r.status, existing: true }) : Response.json({ runId: r.runId, status: r.status }, { status: 202 });
});

/** GET /api/diagnosis/runs?page= —— 本租户的体检历史，按时间倒序 */
export const GET = withUser('aiDiagnosis.read', async (request, who) => {
  const page = Number(new URL(request.url).searchParams.get('page') ?? '1');
  return Response.json(await listRunsView(diagnosisDeps().db, who.scope, Number.isInteger(page) && page > 0 ? page : 1));
});
