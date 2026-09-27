import { DbPurgeAcker } from '../tenancy/purge.js';
import { DbQuotaChecker } from '../tenancy/quota.js';
import { DbStoreBindingLookup } from '../tenancy/store-lookup.js';
import type { Db } from './db.js';
import { MembershipPermissionChecker } from './permissions.js';
import type { Redis } from './redis.js';

/**
 * 各接口的正式实现登记表（001 T011，contracts/stub-replacements.md）：web 和 worker 都从这里取。
 * 替身（InMemoryStoreBindingLookup、AllowAllQuotaChecker、AllowAllPermissionChecker、DevAdminTokenAuth、LogPurgeAcker、DevAuth）
 * 只能在测试或本地开发中显式注入；它们创建时会登记，生产环境启动时 assertNoStubsInProduction() 发现任何替身即退出。
 *
 * | 接口 | 正式实现 |
 * |---|---|
 * | SessionResolver | auth/session-resolver.ts（Cookie sid） |
 * | DeviceTokenResolver | auth/device-token.ts |
 * | StoreBindingLookup | tenancy/store-lookup.ts |
 * | QuotaChecker | tenancy/quota.ts |
 * | PermissionChecker | shared/permissions.ts（按成员关系和权限矩阵） |
 * | AdminAuth | auth/operator-auth.ts（运营方会话 + TOTP） |
 * | PurgeAcker | tenancy/purge.ts |
 */
export function createProviders(db: Db, redis: Redis) {
  return {
    stores: new DbStoreBindingLookup(db),
    quota: new DbQuotaChecker(db, redis),
    permissions: new MembershipPermissionChecker(db),
    purgeAcker: new DbPurgeAcker(db),
  };
}
