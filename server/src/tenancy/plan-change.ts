import { z } from 'zod';
import type { UserContext } from '../auth/session-resolver.js';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { forbiddenError, HttpError, notFoundError } from '../shared/http-error.js';
import { notify } from '../shared/notifications.js';
import { writeEvent } from '../shared/outbox.js';
import { roleCan } from '../shared/permissions.js';
import { tenantScope, type TenantScope } from '../shared/tenant/scope.js';
import { getCurrentPlan, PLAN_CODES } from './plans.js';

/**
 * 套餐变更（001 T047，FR-024）：运营方设置套餐 → 写 TenantPlan、审计、plan.changed；
 * 已生效的降级立即执行：超过店铺数上限时只保留最早绑定的 maxStores 家继续同步，其余暂停，并通知所有者去选择；
 * 升级时恢复因套餐暂停的店铺（在新上限内）。
 */
export async function enforceStoreLimit(tx: Tx, scope: TenantScope, now: Date = new Date()): Promise<{ paused: number; resumed: number }> {
  const max = (await getCurrentPlan(tx, scope, now)).limits.maxStores;
  const active = await tx.store.findMany({ where: { tenantId: scope.tenantId, status: 'ACTIVE' }, orderBy: { boundAt: 'asc' } });
  const syncing = active.filter((s) => s.syncEnabled);
  let paused = 0;
  let resumed = 0;
  if (max !== null && syncing.length > max) {
    const pause = syncing.slice(max).map((s) => s.id);
    paused = (await tx.store.updateMany({ where: { tenantId: scope.tenantId, id: { in: pause } }, data: { syncEnabled: false } })).count;
    const owner = await tx.membership.findFirst({ where: { tenantId: scope.tenantId, role: 'OWNER' }, select: { userId: true } });
    await notify(tx, scope, { ...(owner ? { userId: owner.userId } : {}), type: 'SYNC_PAUSED_BY_PLAN', payload: { pausedStores: paused, maxStores: max } });
  } else {
    const room = max === null ? Infinity : max - syncing.length;
    const resume = active.filter((s) => !s.syncEnabled).slice(0, Math.max(0, room)).map((s) => s.id);
    if (resume.length > 0) resumed = (await tx.store.updateMany({ where: { tenantId: scope.tenantId, id: { in: resume } }, data: { syncEnabled: true } })).count;
  }
  return { paused, resumed };
}

const setPlanBody = z.object({ planCode: z.enum(PLAN_CODES), effectiveFrom: z.iso.datetime({ offset: true }).optional(), reason: z.string().trim().min(1).max(200) });

export async function setPlan(db: Db, operatorId: string, tenantId: string, body: unknown, now: Date = new Date()) {
  const p = setPlanBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请选择套餐并填写原因');
  const tenant = await db.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw notFoundError('租户');
  const scope = tenantScope(tenantId);
  const effectiveFrom = p.data.effectiveFrom ? new Date(p.data.effectiveFrom) : now;
  return db.$transaction(async (tx) => {
    const from = await getCurrentPlan(tx, scope, now);
    await tx.tenantPlan.create({ data: { tenantId, planCode: p.data.planCode, effectiveFrom, setByOperatorId: operatorId, reason: p.data.reason } });
    await writeAudit(tx, { tenantId, actorType: 'OPERATOR', actorId: operatorId, action: 'plan.set', targetType: 'Tenant', targetId: tenantId, before: { plan: from.code }, after: { plan: p.data.planCode, effectiveFrom: effectiveFrom.toISOString() }, reason: p.data.reason });
    await writeEvent(tx, scope, 'plan.changed', { fromPlan: from.code, toPlan: p.data.planCode, effectiveFrom: effectiveFrom.toISOString() });
    const enforced = effectiveFrom.getTime() <= now.getTime() ? await enforceStoreLimit(tx, scope, now) : { paused: 0, resumed: 0 };
    return { planCode: p.data.planCode, effectiveFrom: effectiveFrom.toISOString(), ...enforced };
  });
}

/** 降级后由所有者选择保留同步的店铺（POST /api/stores/sync-selection），数量不能超过上限 */
export async function selectSyncStores(db: Db, actor: UserContext, body: unknown): Promise<{ syncing: string[] }> {
  if (!roleCan(actor.role, 'store.syncSelection')) throw forbiddenError();
  const p = z.object({ storeIds: z.array(z.string().min(1)).max(100) }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '缺少 storeIds');
  const ids = [...new Set(p.data.storeIds)];
  return db.$transaction(async (tx) => {
    const max = (await getCurrentPlan(tx, actor.scope)).limits.maxStores;
    if (max !== null && ids.length > max) throw new HttpError(403, 'PLAN_LIMIT', `当前套餐最多同步 ${max} 家店铺`, { maxStores: max });
    const active = await tx.store.findMany({ where: { tenantId: actor.scope.tenantId, status: 'ACTIVE' }, select: { id: true } });
    const activeIds = new Set(active.map((s) => s.id));
    if (ids.some((id) => !activeIds.has(id))) throw notFoundError('店铺');
    await tx.store.updateMany({ where: { tenantId: actor.scope.tenantId, status: 'ACTIVE' }, data: { syncEnabled: false } });
    await tx.store.updateMany({ where: { tenantId: actor.scope.tenantId, id: { in: ids } }, data: { syncEnabled: true } });
    return { syncing: ids };
  });
}

