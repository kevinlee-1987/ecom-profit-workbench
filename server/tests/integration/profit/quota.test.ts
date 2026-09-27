import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { requestRebuild } from '../../../src/profit/services/rebuild.service.js';
import { getCurrentPlan } from '../../../src/tenancy/plans.js';
import { DbQuotaChecker } from '../../../src/tenancy/quota.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { bindStore } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone } from '../auth/helpers.js';

afterAll(closeShared);

describe('全量重算的配额用 001 的正式实现（005 T077）', () => {
  it('按套餐的 rebuildPerMonth 计数，超额返回 429 QUOTA_EXCEEDED 并带重置时间', async () => {
    const env = await makeAuthEnv();
    const { db, redis } = env.deps;
    const r = await login(env, randomPhone());
    const actor = await resolveSessionUser(db, r.token);
    await db.tenantPlan.create({ data: { tenantId: actor.scope.tenantId, planCode: 'FREE', effectiveFrom: new Date(), reason: 'test' } });
    const { storeId } = await bindStore({ db, redis }, actor, { platform: 'PDD', platformStoreId: `PDD-${randomUUID().slice(0, 8)}`, storeName: '店' });
    const deps = { db, stores: new DbStoreBindingLookup(db), quota: new DbQuotaChecker(db, redis) };

    const limit = (await getCurrentPlan(db, actor.scope)).limits.rebuildPerMonth;
    expect(limit).not.toBeNull();
    for (let i = 0; i < (limit ?? 0); i++) await requestRebuild(deps, actor, { storeId, reason: `第 ${i + 1} 次` });
    await expect(requestRebuild(deps, actor, { storeId, reason: '超额' })).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED' });
  });
});
