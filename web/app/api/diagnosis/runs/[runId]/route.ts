import { getRunView } from '@pdd-profit/server/diagnosis/services/query.service.js';
import { diagnosisDeps } from '../../../../../lib/deps.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/diagnosis/runs/:runId —— 进行中返回状态；完成返回报告与结论；不返回代号表、校验日志、模型用量；其他租户的 runId 404 */
export const GET = withUser<{ params: Promise<{ runId: string }> }>('aiDiagnosis.read', async (_request, who, ctx) =>
  Response.json(await getRunView(diagnosisDeps().db, who.scope, (await ctx.params).runId)),
);
