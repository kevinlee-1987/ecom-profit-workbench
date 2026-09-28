import { z } from 'zod';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import { writeEvent } from '../shared/outbox.js';
import { tenantScope } from '../shared/tenant/scope.js';
import { enforceStoreLimit } from '../tenancy/plan-change.js';
import { isPlanCode, PLAN_CODES, readPlan, type PlanCode, type PlanLimits } from '../tenancy/plans.js';
import { bumpVersion, currentVersion } from './config-version.js';
import { validatePlanLimits } from './plan-limits.js';

/**
 * 套餐配置（008 US2，contracts/admin-api.md 第 2 节，research R6）：
 * Plan 表是额度的唯一来源；保存后在同一事务内，对当前生效套餐为该 code 的每个租户执行 001 的 enforceStoreLimit
 * （调低上限时暂停超出的店铺并通知所有者，调高时恢复因套餐暂停的店铺），并写 plan.changed。
 */

export interface PlanView {
  code: PlanCode;
  name: string;
  limits: PlanLimits;
  tenantCount: number;
}

/** 当前生效套餐为 code 的租户（没有套餐记录的按免费版，与 getCurrentPlan 一致）；已永久删除的租户除外 */
async function tenantsOnPlan(db: Db | Tx, code: PlanCode, now: Date): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ tenantId: string }>>`
    SELECT t."id" AS "tenantId" FROM "Tenant" t
    LEFT JOIN LATERAL (
      SELECT tp."planCode" FROM "TenantPlan" tp
      WHERE tp."tenantId" = t."id" AND tp."effectiveFrom" <= ${now}
      ORDER BY tp."effectiveFrom" DESC, tp."createdAt" DESC LIMIT 1
    ) p ON true
    WHERE t."purgedAt" IS NULL AND COALESCE(p."planCode", 'FREE') = ${code}`;
  return rows.map((r) => r.tenantId);
}

async function tenantCounts(db: Db, now: Date): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<Array<{ code: string; n: bigint }>>`
    SELECT COALESCE(p."planCode", 'FREE') AS "code", count(*) AS "n" FROM "Tenant" t
    LEFT JOIN LATERAL (
      SELECT tp."planCode" FROM "TenantPlan" tp
      WHERE tp."tenantId" = t."id" AND tp."effectiveFrom" <= ${now}
      ORDER BY tp."effectiveFrom" DESC, tp."createdAt" DESC LIMIT 1
    ) p ON true
    WHERE t."purgedAt" IS NULL
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.code, Number(r.n)]));
}

/** 按新的店铺上限，正在同步的店铺数会超出的租户数 */
async function overLimit(db: Db | Tx, tenantIds: string[], maxStores: number | null): Promise<number> {
  if (maxStores === null || tenantIds.length === 0) return 0;
  const rows = await db.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS "n" FROM (
      SELECT s."tenantId" FROM "Store" s
      WHERE s."tenantId" = ANY(${tenantIds}::text[]) AND s."status" = 'ACTIVE' AND s."syncEnabled" = true
      GROUP BY s."tenantId" HAVING count(*) > ${maxStores}
    ) x`;
  return Number(rows[0]?.n ?? 0);
}

export async function listPlans(db: Db, now: Date = new Date()): Promise<{ version: number; items: PlanView[] }> {
  const counts = await tenantCounts(db, now);
  const items: PlanView[] = [];
  for (const code of PLAN_CODES) {
    const p = await readPlan(db, code);
    items.push({ code, name: p.name, limits: p.limits, tenantCount: counts.get(code) ?? 0 });
  }
  return { version: await currentVersion(db, 'plans'), items };
}

const updateBody = z.object({
  name: z.string().trim().min(1).max(20),
  limits: z.unknown(),
  expectedVersion: z.number().int().min(0),
  reason: z.string().trim().min(1).max(200),
  dryRun: z.boolean().optional(),
});

export interface UpdatePlanResult {
  overLimitTenants: number;
  version?: number;
  item?: PlanView;
  paused?: number;
  resumed?: number;
}

export async function updatePlan(db: Db, operatorId: string, code: string, body: unknown, now: Date = new Date()): Promise<UpdatePlanResult> {
  if (!isPlanCode(code)) throw notFoundError('套餐');
  const p = updateBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写套餐名称（1–20 字）和原因');
  const limits = validatePlanLimits(p.data.limits);
  const name = p.data.name;

  if (p.data.dryRun) return { overLimitTenants: await overLimit(db, await tenantsOnPlan(db, code, now), limits.maxStores) };

  return db.$transaction(
    async (tx) => {
      const version = await bumpVersion(tx, 'plans', p.data.expectedVersion, operatorId);
      const before = await readPlan(tx, code);
      await tx.plan.upsert({ where: { code }, create: { code, name, limits: { ...limits } }, update: { name, limits: { ...limits } } });
      const tenants = await tenantsOnPlan(tx, code, now);
      const overLimitTenants = await overLimit(tx, tenants, limits.maxStores);
      let paused = 0;
      let resumed = 0;
      let affected = 0;
      for (const tenantId of tenants) {
        const scope = tenantScope(tenantId);
        const r = await enforceStoreLimit(tx, scope, now);
        paused += r.paused;
        resumed += r.resumed;
        if (r.paused > 0 || r.resumed > 0) affected++;
        await writeEvent(tx, scope, 'plan.changed', { fromPlan: code, toPlan: code, effectiveFrom: now.toISOString() });
      }
      await writeAudit(tx, {
        tenantId: null,
        actorType: 'OPERATOR',
        actorId: operatorId,
        action: 'platform.plan.update',
        targetType: 'Plan',
        targetId: code,
        before: { name: before.name, limits: { ...before.limits } },
        after: { name, limits: { ...limits }, affectedTenants: affected },
        reason: p.data.reason,
      });
      return { version, item: { code, name, limits, tenantCount: tenants.length }, overLimitTenants, paused, resumed };
    },
    { timeout: 60_000 },
  );
}
