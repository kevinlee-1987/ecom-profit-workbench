import { matchDiagnosisIntent, NOT_DIAGNOSIS_REPLY } from '@pdd-profit/server/diagnosis/intent.js';
import { startRun } from '@pdd-profit/server/diagnosis/services/run.service.js';
import { z } from 'zod';
import { diagnosisDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({ text: z.string().max(200), storeIds: z.union([z.literal('all'), z.array(z.string().min(1).max(64)).min(1).max(20)]).default('all') });

/** POST /api/diagnosis/intent —— {text, storeIds}：识别为体检意图时等同于发起 7 天体检，否则返回固定回复（research R9，不调用模型） */
export const POST = withUser('aiDiagnosis.run', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '输入不能超过 200 字');
  if (!matchDiagnosisIntent(p.data.text)) return Response.json({ reply: NOT_DIAGNOSIS_REPLY });
  const r = await startRun(diagnosisDeps(), who.scope, { storeIds: p.data.storeIds, days: 7, trigger: 'MANUAL', requestedBy: who.userId });
  return r.existing ? Response.json({ runId: r.runId, status: r.status, existing: true }) : Response.json({ runId: r.runId, status: r.status }, { status: 202 });
});
