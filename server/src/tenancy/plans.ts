import type { Db, Tx } from '../shared/db.js';
import type { TenantScope } from '../shared/tenant/scope.js';

/**
 * 套餐（001 data-model §5，research R11，T013）：额度为 null 表示不限。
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

export const PLANS: Record<PlanCode, { name: string; limits: PlanLimits }> = {
  BETA: { name: '内测', limits: { maxStores: 20, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  FREE: { name: '免费版', limits: { maxStores: 1, visibleDays: 7, aiDiagnosisPerMonth: 3, autoDiagnosisPerWeek: 1, rebuildPerMonth: 3, uploadsPerHourPerStore: 60 } },
  PAID_1: { name: '付费 1 店', limits: { maxStores: 1, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  PAID_2: { name: '付费 5 店', limits: { maxStores: 5, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
  PAID_3: { name: '付费 20 店', limits: { maxStores: 20, visibleDays: null, aiDiagnosisPerMonth: null, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 } },
};

export const isPlanCode = (s: string): s is PlanCode => (PLAN_CODES as readonly string[]).includes(s);

/** 写入或更新套餐种子数据（seed 脚本、worker 启动、测试都会调用；幂等） */
export async function ensurePlans(db: Db): Promise<void> {
  for (const code of PLAN_CODES) {
    const p = PLANS[code];
    await db.plan.upsert({ where: { code }, create: { code, name: p.name, limits: { ...p.limits } }, update: { name: p.name, limits: { ...p.limits } } });
  }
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
  return { code, name: PLANS[code].name, limits: PLANS[code].limits, effectiveFrom: tp?.effectiveFrom ?? null };
}
