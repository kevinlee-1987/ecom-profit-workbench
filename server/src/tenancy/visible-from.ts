import type { Db, Tx } from '../shared/db.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import type { VisibleRange, VisibleRangeProvider } from '../shared/visible-range.js';
import { getCurrentPlan } from './plans.js';

/**
 * 当前套餐允许查看的最早日期（001 FR-023，T046）：今天（北京时间）− visibleDays + 1；不限时返回 null。
 * 005 的查询服务和 006 看板必须用它截取日期范围（数据仍然保存，升级后即可查看）。
 */
export async function visibleFrom(db: Db | Tx, scope: TenantScope, now: Date = new Date()): Promise<string | null> {
  const days = (await getCurrentPlan(db, scope, now)).limits.visibleDays;
  if (days === null) return null;
  const today = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
  return new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** VisibleRangeProvider 的正式实现（006 T013/T066）：按当前套餐计算，不缓存 */
export class PlanVisibleRangeProvider implements VisibleRangeProvider {
  constructor(
    private readonly db: Db,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async get(scope: TenantScope): Promise<VisibleRange> {
    const now = this.clock();
    const days = (await getCurrentPlan(this.db, scope, now)).limits.visibleDays;
    return { visibleFrom: await visibleFrom(this.db, scope, now), visibleDays: days };
  }
}
