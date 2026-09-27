import { Queue } from 'bullmq';
import type { Db } from '../shared/db.js';
import type { Incoming } from '../shared/incoming.js';
import type { PermissionChecker } from '../shared/permission.js';
import { MembershipPermissionChecker } from '../shared/permissions.js';
import type { Redis } from '../shared/redis.js';
import type { StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { CostDeps, MissingCostProvider } from './deps.js';
import { COSTS_QUEUE } from './jobs/queue.js';
import { EmptyMissingCostProvider } from './stubs.js';

/**
 * 组装 004 的依赖：数据库、Redis、incoming 目录、店铺绑定与 003 共用一份。
 * 权限按 001 的成员关系和权限矩阵判断；缺成本清单由 005 提供（web、worker 组装时注入）。
 */
export function createCostDeps(
  base: { db: Db; redis: Redis; incoming: Incoming; stores: StoreBindingLookup },
  env: NodeJS.ProcessEnv = process.env,
  overrides: { permissions?: PermissionChecker; missing?: MissingCostProvider } = {},
): CostDeps {
  return {
    ...base,
    queue: new Queue(COSTS_QUEUE, { connection: base.redis }),
    permissions: overrides.permissions ?? new MembershipPermissionChecker(base.db),
    missing: overrides.missing ?? new EmptyMissingCostProvider(),
    maxImportBytes: Number(env['MAX_COST_IMPORT_MB'] ?? '10') * 1024 * 1024,
    importsPerHour: Number(env['COST_IMPORTS_PER_HOUR'] ?? '30'),
  };
}
