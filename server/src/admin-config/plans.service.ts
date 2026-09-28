import { z } from 'zod';
import { alert } from '../shared/alert.js';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { log } from '../shared/log.js';
import type { Redis } from '../shared/redis.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import { writeEvent } from '../shared/outbox.js';
import { tenantScope } from '../shared/tenant/scope.js';
import { enforceStoreLimit } from '../tenancy/plan-change.js';
import { isPlanCode, PLAN_CODES, readPlan, readPlans, type PlanCode, type PlanLimits } from '../tenancy/plans.js';
import { bumpVersion, currentVersion } from './config-version.js';
import { validatePlanLimits } from './plan-limits.js';

/**
 * 套餐配置（008 US2，contracts/admin-api.md 第 2 节，research R6）：
 * Plan 表是额度的唯一来源。保存分两步：
 * 1. 短事务：版本号、写 Plan、审计（提交后所有配额判定立即按新额度）
 * 2. 只有店铺上限变化时，逐个租户用小事务执行 001 的 enforceStoreLimit（调低暂停超出的店铺并通知所有者，调高恢复因套餐暂停的店铺）并写 plan.changed；
 *    某个租户失败只告警，不影响其他租户。只改名称或其他额度时不动任何店铺——否则会把所有者自己暂停的店铺重新打开（008 审查）。
 * 分两步也避免了租户很多时的大事务超时，以及大事务期间并发操作读到旧额度的窗口。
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
  const [counts, plans, version] = await Promise.all([tenantCounts(db, now), readPlans(db), currentVersion(db, 'plans')]);
  return { version, items: PLAN_CODES.map((code) => ({ code, name: plans[code].name, limits: plans[code].limits, tenantCount: counts.get(code) ?? 0 })) };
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

export async function updatePlan(deps: { db: Db; redis: Redis }, operatorId: string, code: string, body: unknown, now: Date = new Date()): Promise<UpdatePlanResult> {
  const { db } = deps;
  if (!isPlanCode(code)) throw notFoundError('套餐');
  const p = updateBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写套餐名称（1–20 字）和原因');
  const limits = validatePlanLimits(p.data.limits);
  const name = p.data.name;

  if (p.data.dryRun) return { overLimitTenants: await overLimit(db, await tenantsOnPlan(db, code, now), limits.maxStores) };

  const saved = await db.$transaction(async (tx) => {
    const version = await bumpVersion(tx, 'plans', p.data.expectedVersion, operatorId);
    const before = await readPlan(tx, code);
    await tx.plan.upsert({ where: { code }, create: { code, name, limits: { ...limits } }, update: { name, limits: { ...limits } } });
    const tenants = await tenantsOnPlan(tx, code, now);
    const overLimitTenants = await overLimit(tx, tenants, limits.maxStores);
    await writeAudit(tx, {
      tenantId: null,
      actorType: 'OPERATOR',
      actorId: operatorId,
      action: 'platform.plan.update',
      targetType: 'Plan',
      targetId: code,
      before: { name: before.name, limits: { ...before.limits } },
      // affectedTenants：按新店铺上限会有店铺暂停同步的租户数
      after: { name, limits: { ...limits }, affectedTenants: overLimitTenants },
      reason: p.data.reason,
    });
    return { version, tenants, overLimitTenants, maxStoresChanged: before.limits.maxStores !== limits.maxStores };
  });

  let paused = 0;
  let resumed = 0;
  if (saved.maxStoresChanged) {
    for (const tenantId of saved.tenants) {
      const scope = tenantScope(tenantId);
      try {
        const r = await db.$transaction(async (tx) => {
          const e = await enforceStoreLimit(tx, scope, now);
          await writeEvent(tx, scope, 'plan.changed', { fromPlan: code, toPlan: code, effectiveFrom: now.toISOString() });
          return e;
        });
        paused += r.paused;
        resumed += r.resumed;
      } catch (e) {
        log('error', 'admin.plan-enforce-failed', { tenantId, code, error: e instanceof Error ? e.name : 'unknown' });
        await alert(deps.redis, { code: 'PLAN_ENFORCE_FAILED', tenantId, details: { plan: code } });
      }
    }
  }
  return { version: saved.version, item: { code, name, limits, tenantCount: saved.tenants.length }, overLimitTenants: saved.overLimitTenants, paused, resumed };
}
