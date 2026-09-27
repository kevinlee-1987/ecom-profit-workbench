import type { Db, Tx } from '../shared/db.js';
import type { TenantScope } from '../shared/tenant/scope.js';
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
