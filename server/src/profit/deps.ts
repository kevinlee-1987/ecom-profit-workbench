import type { Db } from '../shared/db.js';
import type { QuotaChecker } from '../shared/quota.js';
import type { Redis } from '../shared/redis.js';
import type { StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { VisibleRangeProvider } from '../shared/visible-range.js';
import type { ProfitQueue } from './jobs/queue.js';

/** 005 利润引擎需要的依赖；web 和 worker 各自组装一份 */
export interface ProfitDeps {
  db: Db;
  redis: Redis;
  queue: ProfitQueue;
  stores: StoreBindingLookup;
  quota: QuotaChecker;
  /** 套餐可查看范围：读接口按它截取日期（T083） */
  visible: VisibleRangeProvider;
}
