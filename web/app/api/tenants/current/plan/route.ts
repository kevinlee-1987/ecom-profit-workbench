import { getCurrentPlan } from '@pdd-profit/server/tenancy/plans.js';
import { DbQuotaChecker, monthPeriod, usedCount } from '@pdd-profit/server/tenancy/quota.js';
import { visibleFrom } from '@pdd-profit/server/tenancy/visible-from.js';
import { authDeps } from '../../../../../lib/deps.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/tenants/current/plan — {plan, limits, usage, visibleFrom}（所有角色） */
export const GET = withUser('dashboard.read', async (_request, who) => {
  const { db, redis } = authDeps();
  const plan = await getCurrentPlan(db, who.scope);
  const period = monthPeriod(new Date());
  const ai = await new DbQuotaChecker(db, redis).peekAiDiagnosis(who.scope);
  return Response.json({
    plan: { code: plan.code, name: plan.name },
    limits: plan.limits,
    usage: {
      periodStart: period.start,
      resetAt: period.resetAt,
      aiDiagnosis: ai.used,
      rebuild: await usedCount(db, who.scope, 'REBUILD', period.start),
      activeStores: await db.store.count({ where: { tenantId: who.scope.tenantId, status: 'ACTIVE' } }),
      syncingStores: await db.store.count({ where: { tenantId: who.scope.tenantId, status: 'ACTIVE', syncEnabled: true } }),
    },
    visibleFrom: await visibleFrom(db, who.scope),
  });
});
