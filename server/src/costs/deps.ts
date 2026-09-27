import type { Db } from '../shared/db.js';
import type { Incoming } from '../shared/incoming.js';
import type { PermissionChecker } from '../shared/permission.js';
import type { Redis } from '../shared/redis.js';
import type { StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { TenantScope } from '../shared/tenant/scope.js';

/** 缺成本的 SKU（由 005 的 missingCostSkus 提供，004 research R7） */
export interface MissingCostSku {
  productId: string;
  skuId: string;
  merchantCode: string | null;
  productName: string | null;
  skuSpec: string | null;
  orderCount: number;
  /** 成交额，Decimal 字符串 */
  income: string;
}

/** 缺成本清单的来源（001 contracts/stub-replacements.md 中的 MissingCostProvider，005 T041 实现后替换） */
export interface MissingCostProvider {
  missingCostSkus(scope: TenantScope, storeId: string, from?: string, to?: string): Promise<MissingCostSku[]>;
}

/** 成本队列上的任务 */
export interface CostQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string } & Record<string, unknown>): Promise<unknown>;
}

/** 004 成本表需要的依赖；web 和 worker 各自组装一份（incoming 目录同机共享） */
export interface CostDeps {
  db: Db;
  redis: Redis;
  incoming: Incoming;
  queue: CostQueue;
  stores: StoreBindingLookup;
  permissions: PermissionChecker;
  missing: MissingCostProvider;
  maxImportBytes: number;
  /** 每个租户每小时最多导入上传次数（research R12） */
  importsPerHour: number;
}
