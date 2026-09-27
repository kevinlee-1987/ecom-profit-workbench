import { Queue } from 'bullmq';
import type { MissingCostProvider } from '../costs/deps.js';
import type { Db } from '../shared/db.js';
import type { QuotaChecker } from '../shared/quota.js';
import type { Redis } from '../shared/redis.js';
import type { StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import { PlanVisibleRangeProvider } from '../tenancy/visible-from.js';
import type { ProfitDeps } from './deps.js';
import { PROFIT_QUEUE } from './jobs/queue.js';
import { missingCostSkus } from './services/profit-query.service.js';

/** 组装 005 的依赖：数据库、Redis、店铺绑定、配额与 003 共用一份；可查看范围按套餐计算 */
export function createProfitDeps(base: { db: Db; redis: Redis; stores: StoreBindingLookup; quota: QuotaChecker }): ProfitDeps {
  return { ...base, queue: new Queue(PROFIT_QUEUE, { connection: base.redis }), visible: new PlanVisibleRangeProvider(base.db) };
}

/** 004 缺成本清单的真实来源（替换 EmptyMissingCostProvider，004 T045 的一半） */
export function profitMissingCostProvider(deps: Pick<ProfitDeps, 'db' | 'stores'>): MissingCostProvider {
  return {
    missingCostSkus: async (scope, storeId, from, to) => (await missingCostSkus(deps, scope, storeId, from, to)).map(({ storeId: _s, ...rest }) => rest),
  };
}
