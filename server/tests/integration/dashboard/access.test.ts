import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { openDashboard, requireDashboardScope, systemDashboardScope } from '../../../src/dashboard/access.js';
import { bindStore, transferStore, unbindStore } from '../../../src/tenancy/store.js';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { closeShared, login, randomPhone } from '../auth/helpers.js';
import { makeDashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

const catchErr = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { status: number; code: string; message: string });

describe('看板鉴权入口（006 T017）', () => {
  it('其他租户的店铺 → 404，错误与不存在的店铺逐字段相同；混入一个也 404', async () => {
    const a = await makeDashEnv(2);
    const b = await makeDashEnv(1);
    const other = await catchErr(requireDashboardScope(a.deps, a.who, [b.stores[0] as string]));
    const missing = await catchErr(requireDashboardScope(a.deps, a.who, ['no-such-store']));
    expect(other).toMatchObject({ status: 404, code: 'NOT_FOUND', message: '店铺不存在或无权查看' });
    expect({ ...(other as object), stack: undefined }).toEqual({ ...(missing as object), stack: undefined });
    await expect(requireDashboardScope(a.deps, a.who, [a.stores[0] as string, b.stores[0] as string])).rejects.toMatchObject({ status: 404 });
    const ok = await requireDashboardScope(a.deps, a.who, 'all');
    expect(ok.storeIds.sort()).toEqual([...a.stores].sort());
  });

  it('VIEWER 可以看，canWrite 都为 false；OWNER 可以写', async () => {
    const a = await makeDashEnv(1);
    expect((await requireDashboardScope(a.deps, a.who, 'all')).canWrite).toEqual({ cost: true, sellerFee: true, plan: true });
    expect((await requireDashboardScope(a.deps, { ...a.who, role: 'VIEWER' }, 'all')).canWrite).toEqual({ cost: false, sellerFee: false, plan: false });
  });

  it('本租户 UNBOUND、PENDING_DELETE、TRANSFERRED_OUT 的店铺 → 404，且 all 不包含它们', async () => {
    const a = await makeDashEnv(3);
    const { db, redis } = a.auth.deps;
    const [s1, s2, s3] = a.stores as [string, string, string];
    await unbindStore({ db, redis }, a.who, s1, { deleteData: false });
    await unbindStore({ db, redis }, a.who, s2, { deleteData: true });
    const store3 = await db.store.findFirstOrThrow({ where: { tenantId: a.tenantId, id: s3 } });
    const b = await login(a.auth, randomPhone());
    await transferStore({ db, redis }, await resolveSessionUser(db, b.token), { platform: 'PDD', platformStoreId: store3.platformStoreId, confirm: true });
    for (const id of [s1, s2, s3]) await expect(requireDashboardScope(a.deps, a.who, [id])).rejects.toMatchObject({ status: 404 });
    expect((await requireDashboardScope(a.deps, a.who, 'all')).storeIds).toEqual([]);
    const fresh = (await bindStore({ db, redis }, a.who, { platform: 'PDD', platformStoreId: `PDD-${randomUUID().slice(0, 6)}`, storeName: '新店' })).storeId;
    expect((await requireDashboardScope(a.deps, a.who, 'all')).storeIds).toEqual([fresh]);
  });

  it('openDashboard：Cookie 中已不属于本租户的店铺被去掉（不报 404）；URL 中的其他租户店铺仍然 404', async () => {
    const a = await makeDashEnv(2);
    const b = await makeDashEnv(1);
    const ctx = await openDashboard(a.deps, a.who, {}, { view: 'overview', prefs: { stores: [a.stores[0] as string, b.stores[0] as string] } });
    expect(ctx.scope.storeIds).toEqual([a.stores[0]]);
    const gone = await openDashboard(a.deps, a.who, {}, { view: 'overview', prefs: { stores: [b.stores[0] as string] } });
    expect(gone.scope.storeIds.sort()).toEqual([...a.stores].sort());
    await expect(openDashboard(a.deps, a.who, { stores: b.stores[0] as string }, { view: 'overview' })).rejects.toMatchObject({ status: 404 });
    expect(Object.keys(ctx.runs)).toEqual([a.stores[0]]);
  });

  it('systemDashboardScope（007 用）：只含 ACTIVE 店铺；他租户店铺 404；canWrite 全为 false', async () => {
    const a = await makeDashEnv(2);
    const b = await makeDashEnv(1);
    const s = await systemDashboardScope(a.deps, a.tenantId);
    expect(s.storeIds.sort()).toEqual([...a.stores].sort());
    expect(s.canWrite).toEqual({ cost: false, sellerFee: false, plan: false });
    await expect(systemDashboardScope(a.deps, a.tenantId, [b.stores[0] as string])).rejects.toMatchObject({ status: 404 });
  });
});
