import type { DiagnosisRun, Prisma } from '../../generated/prisma/client.js';
import type { Db, Tx } from '../../shared/db.js';
import { isUniqueViolation } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';

/**
 * 体检任务（007 T018，data-model §1）。第一个参数都是 TenantScope。
 * 创建时撞上部分唯一索引（同一租户已有进行中的体检 / 本周自动体检已执行）→ 返回已有的那一条。
 */
export type RunCreate = Omit<Prisma.DiagnosisRunUncheckedCreateInput, 'tenantId' | 'status'>;

/** 进行中超过这个时长的体检视为卡死（worker 崩溃、入队失败）：正常体检 55 秒内必定结束 */
export const STALE_RUN_MS = 5 * 60_000;
const ACTIVE = ['QUEUED', 'GATHERING', 'WRITING'] as const;

/** 把卡死的体检标为 FAILED（STALE，不扣次数），否则部分唯一索引会让这个租户再也发起不了体检 */
export async function expireStaleRuns(db: Db, scope: TenantScope, now: Date): Promise<number> {
  const r = await db.diagnosisRun.updateMany({
    where: { tenantId: scope.tenantId, status: { in: [...ACTIVE] }, createdAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } },
    data: { status: 'FAILED', failureCode: 'STALE', charged: false, finishedAt: now },
  });
  return r.count;
}

export async function createRun(db: Db, scope: TenantScope, data: RunCreate): Promise<{ run: DiagnosisRun; existing: boolean }> {
  try {
    return { run: await db.diagnosisRun.create({ data: { ...data, tenantId: scope.tenantId, status: 'QUEUED' } }), existing: false };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const active = await db.diagnosisRun.findFirst({ where: { tenantId: scope.tenantId, status: { in: [...ACTIVE] } } });
    if (active) return { run: active, existing: true };
    if (data.isoWeek) {
      const weekly = await db.diagnosisRun.findFirst({ where: { tenantId: scope.tenantId, trigger: 'WEEKLY_AUTO', isoWeek: data.isoWeek } });
      if (weekly) return { run: weekly, existing: true };
    }
    throw e;
  }
}

export async function getRun(db: Db | Tx, scope: TenantScope, id: string): Promise<DiagnosisRun | null> {
  return db.diagnosisRun.findFirst({ where: { tenantId: scope.tenantId, id } });
}

/** 按状态机推进；from 不匹配（例如已经被别的 worker 处理）时不更新，返回 false */
export async function advanceRun(db: Db | Tx, scope: TenantScope, id: string, from: DiagnosisRun['status'][], data: Prisma.DiagnosisRunUncheckedUpdateManyInput): Promise<boolean> {
  const r = await db.diagnosisRun.updateMany({ where: { tenantId: scope.tenantId, id, status: { in: from } }, data });
  return r.count === 1;
}

/** 历史列表：不返回 findings、aliasMap、validationLog */
export async function listRuns(db: Db, scope: TenantScope, page: number, pageSize = 20) {
  return db.diagnosisRun.findMany({
    where: { tenantId: scope.tenantId },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: { id: true, trigger: true, storeIds: true, periodFrom: true, periodTo: true, status: true, generator: true, templateReason: true, createdAt: true, finishedAt: true },
  });
}
