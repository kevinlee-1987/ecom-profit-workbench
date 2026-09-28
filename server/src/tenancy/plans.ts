import { z } from 'zod';
import type { Db, Tx } from '../shared/db.js';
import { log } from '../shared/log.js';
import type { TenantScope } from '../shared/tenant/scope.js';

/**
 * 套餐（001 data-model §5，research R11，T013）：额度为 null 表示不限。
 * 008 起以 Plan 表为唯一来源（运营后台可修改）；DEFAULT_PLANS 只作首次初始化的默认值，ensurePlans 不再覆盖已有行。
 * 付费档的 AI 体检次数等定价确定后再配置（目前不限）。所有套餐的 autoDiagnosisPerWeek 都是 1（007 使用）。
 */
export interface PlanLimits {
  maxStores: number | null;
  visibleDays: number | null;
  aiDiagnosisPerMonth: number | null;
  autoDiagnosisPerWeek: number | null;
  rebuildPerMonth: number | null;
  uploadsPerHourPerStore: number | null;
}

export const PLAN_CODES = ['BETA', 'FREE', 'PAID_1', 'PAID_2', 'PAID_3'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export const DEFAULT_PLANS: Record<PlanCode, { name: string; limits: PlanLimits }> = {
  BETA: { name: '内测', limits: { maxStores: 20, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  FREE: { name: '免费版', limits: { maxStores: 1, visibleDays: 7, aiDiagnosisPerMonth: 3, autoDiagnosisPerWeek: 1, rebuildPerMonth: 3, uploadsPerHourPerStore: 60 } },
  PAID_1: { name: '付费 1 店', limits: { maxStores: 1, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  PAID_2: { name: '付费 5 店', limits: { maxStores: 5, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  PAID_3: { name: '付费 20 店', limits: { maxStores: 20, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
};

export const isPlanCode = (s: string): s is PlanCode => (PLAN_CODES as readonly string[]).includes(s);

/** 补齐缺失的套餐（seed 脚本、worker 启动、测试都会调用；幂等）。已有的行不覆盖：运营方在后台修改过的额度保持不变（008 FR-016） */
export async function ensurePlans(db: Db): Promise<void> {
  await db.plan.createMany({
    data: PLAN_CODES.map((code) => ({ code, name: DEFAULT_PLANS[code].name, limits: { ...DEFAULT_PLANS[code].limits } })),
    skipDuplicates: true,
  });
}

const limit = z.number().int().nonnegative().nullable();
/** Plan.limits 的结构（读取时校验，缺字段按默认值补齐） */
export const planLimitsSchema = z.object({
  maxStores: limit,
  visibleDays: limit,
  aiDiagnosisPerMonth: limit,
  autoDiagnosisPerWeek: limit,
  rebuildPerMonth: limit,
  uploadsPerHourPerStore: limit,
});

/** 把 Plan 表的一行解析成名称和额度；行缺失或结构不对时用默认值并写错误日志（只会发生在未初始化或被手工改坏的环境） */
function planFromRow(code: PlanCode, row: { name: string; limits: unknown } | null): { name: string; limits: PlanLimits } {
  const parsed = row ? planLimitsSchema.safeParse({ ...DEFAULT_PLANS[code].limits, ...(row.limits as object) }) : null;
  if (!row || !parsed?.success) {
    log('error', 'plan.row-missing', { code, reason: row ? 'invalid' : 'missing' });
    return DEFAULT_PLANS[code];
  }
  return { name: row.name, limits: parsed.data };
}

export async function readPlan(db: Db | Tx, code: PlanCode): Promise<{ name: string; limits: PlanLimits }> {
  return planFromRow(code, await db.plan.findUnique({ where: { code } }));
}

/** 一次读取全部套餐（运营后台列表用） */
export async function readPlans(db: Db | Tx): Promise<Record<PlanCode, { name: string; limits: PlanLimits }>> {
  const rows = new Map((await db.plan.findMany({ where: { code: { in: [...PLAN_CODES] } } })).map((r) => [r.code, r]));
  return Object.fromEntries(PLAN_CODES.map((code) => [code, planFromRow(code, rows.get(code) ?? null)])) as Record<PlanCode, { name: string; limits: PlanLimits }>;
}

export interface CurrentPlan {
  code: PlanCode;
  name: string;
  limits: PlanLimits;
  effectiveFrom: Date | null;
}

/** 当前生效的套餐：TenantPlan 中生效时间 ≤ 现在的最新一条；没有记录时按 FREE */
export async function getCurrentPlan(db: Db | Tx, scope: TenantScope, now: Date = new Date()): Promise<CurrentPlan> {
  const tp = await db.tenantPlan.findFirst({
    where: { tenantId: scope.tenantId, effectiveFrom: { lte: now } },
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
  });
  const code: PlanCode = tp && isPlanCode(tp.planCode) ? tp.planCode : 'FREE';
  const plan = await readPlan(db, code);
  return { code, name: plan.name, limits: plan.limits, effectiveFrom: tp?.effectiveFrom ?? null };
}
