import { D } from '../../shared/decimal.js';
import { HttpError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { CostDeps, MissingCostSku } from '../deps.js';
import { assertStore } from './common.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 缺成本清单（004 T033，research R7）：直接使用 005 的 missingCostSkus（按完整匹配规则判断），按成交额从高到低排序。
 * 005 实现前使用替身（EmptyMissingCostProvider）。
 */
export async function listMissing(
  deps: Pick<CostDeps, 'stores' | 'missing'>,
  scope: TenantScope,
  storeId: string,
  from?: string | null,
  to?: string | null,
): Promise<{ items: MissingCostSku[] }> {
  await assertStore(deps, scope, storeId);
  for (const d of [from, to]) if (d && !DATE.test(d)) throw new HttpError(400, 'VALIDATION', '日期格式必须是 YYYY-MM-DD');
  const list = await deps.missing.missingCostSkus(scope, storeId, from ?? undefined, to ?? undefined);
  return { items: [...list].sort((a, b) => D(b.income).comparedTo(D(a.income)) || b.orderCount - a.orderCount) };
}
