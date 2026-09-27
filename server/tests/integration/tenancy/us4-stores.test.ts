import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { UserContext } from '../../../src/auth/session-resolver.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { DbPurgeAcker, requestDuePurges } from '../../../src/tenancy/purge.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { approveTransferByOperator, bindStore, cancelStoreDelete, listStores, transferStore, unbindStore } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone, type AuthEnv } from '../auth/helpers.js';

afterAll(closeShared);

async function owner(env: AuthEnv): Promise<UserContext> {
  const r = await login(env, randomPhone());
  return { scope: tenantScope(r.activeTenantId ?? ''), userId: r.user.id, role: 'OWNER', via: 'session' };
}

const pid = () => `PDD-${randomUUID().slice(0, 8)}`;
const deps = (env: AuthEnv) => ({ db: env.deps.db, redis: env.deps.redis });

describe('店铺绑定、转移与解绑（001 US4）', () => {
  it('US4-1：绑定成功，重复绑定幂等；US4-2：超过套餐店铺数 403 PLAN_LIMIT', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const x = pid();
    const r1 = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    const r2 = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    expect(r2).toEqual(r1);
    expect((await listStores(env.deps.db, a.scope)).map((s) => [s.name, s.status, s.syncEnabled])).toEqual([['店 X', 'ACTIVE', true]]);
    expect(await env.deps.db.auditLog.count({ where: { tenantId: a.scope.tenantId, action: 'store.bind' } })).toBe(1);

    await env.deps.db.tenantPlan.create({ data: { tenantId: a.scope.tenantId, planCode: 'FREE', effectiveFrom: new Date(), reason: 'test' } });
    await expect(bindStore(deps(env), a, { platform: 'PDD', platformStoreId: pid(), storeName: '店 Y' })).rejects.toMatchObject({ status: 403, code: 'PLAN_LIMIT' });
  });

  it('US4-3：B 确认转移 → 新 storeId 归 B，A 的记录变为已转出，A 收到通知，发出 store.transferred，两边都有审计；A 的历史数据 B 看不到', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const b = await owner(env);
    const x = pid();
    const { storeId: oldId } = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    await expect(bindStore(deps(env), b, { platform: 'PDD', platformStoreId: x, storeName: '店 X' })).rejects.toMatchObject({ status: 409, code: 'BOUND_TO_OTHER_TENANT', extra: { canTransfer: true } });
    const { storeId: newId } = await transferStore(deps(env), b, { platform: 'PDD', platformStoreId: x, confirm: true });
    expect(newId).not.toBe(oldId);

    const oldStore = await env.deps.db.store.findFirst({ where: { tenantId: a.scope.tenantId, id: oldId } });
    expect(oldStore).toMatchObject({ status: 'TRANSFERRED_OUT', syncEnabled: false, transferredToStoreId: newId });
    expect(await env.deps.db.notification.findMany({ where: { tenantId: a.scope.tenantId }, select: { type: true } })).toEqual([{ type: 'STORE_TRANSFERRED_OUT' }]);
    const ev = await env.deps.db.outboxEvent.findMany({ where: { tenantId: b.scope.tenantId, type: 'store.transferred' } });
    expect(ev[0]?.payload).toMatchObject({ fromTenantId: a.scope.tenantId, fromStoreId: oldId, toTenantId: b.scope.tenantId, toStoreId: newId, platformStoreId: x });
    expect(await env.deps.db.outboxEvent.count({ where: { tenantId: a.scope.tenantId, type: 'notify.requested' } })).toBe(1);
    for (const t of [a, b]) expect(await env.deps.db.auditLog.count({ where: { action: 'store.transfer', tenantId: t.scope.tenantId } })).toBe(1);

    const lookup = new DbStoreBindingLookup(env.deps.db);
    expect(await lookup.getBinding(b.scope, oldId)).toBeNull(); // 历史数据挂在旧 storeId 上，B 看不到
    expect(await lookup.getBinding(a.scope, oldId)).toMatchObject({ status: 'TRANSFERRED_OUT', syncEnabled: false });
    expect(await lookup.getBinding(b.scope, newId)).toMatchObject({ status: 'ACTIVE', syncEnabled: true });
  });

  it('US4-4：7 天内再次转移 → 409 TRANSFER_COOLDOWN（提示联系客服）；运营方可以批准', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const b = await owner(env);
    const x = pid();
    await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    await transferStore(deps(env), b, { platform: 'PDD', platformStoreId: x, confirm: true });
    await expect(bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' })).rejects.toMatchObject({ status: 409, code: 'TRANSFER_COOLDOWN' });
    await expect(transferStore(deps(env), a, { platform: 'PDD', platformStoreId: x, confirm: true })).rejects.toMatchObject({ code: 'TRANSFER_COOLDOWN' });
    const r = await approveTransferByOperator(deps(env), 'op1', { platform: 'PDD', platformStoreId: x, toTenantId: a.scope.tenantId, reason: '客服核实为本人' });
    expect((await listStores(env.deps.db, a.scope)).map((s) => s.storeId)).toContain(r.storeId);
    expect(await env.deps.db.storeTransferAudit.count({ where: { platformStoreId: x, approvedByOperatorId: 'op1' } })).toBe(1);
  });

  it('US4-5：解绑保留数据 → UNBOUND、停止同步、数据可看，重新绑定恢复原 storeId；解绑并删除 → 待删除、立即看不到，30 天内可撤销', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const lookup = new DbStoreBindingLookup(env.deps.db);
    const x = pid();
    const { storeId } = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    await unbindStore(deps(env), a, storeId, { deleteData: false });
    expect(await lookup.getBinding(a.scope, storeId)).toMatchObject({ status: 'UNBOUND', syncEnabled: false });
    expect((await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '店 X' })).storeId).toBe(storeId);

    const now = new Date();
    const v = await unbindStore(deps(env), a, storeId, { deleteData: true }, now);
    expect(v).toMatchObject({ status: 'PENDING_DELETE', syncEnabled: false });
    expect(Date.parse(v.deleteAfter ?? '') - now.getTime()).toBe(30 * 86_400_000);
    expect(await lookup.getBinding(a.scope, storeId)).toBeNull();
    await cancelStoreDelete(deps(env), a, storeId);
    expect(await lookup.getBinding(a.scope, storeId)).toMatchObject({ status: 'UNBOUND' });
  });

  it('到期后发出 store.purge；ingest、costs、profit、diagnosis 都确认后才设置 purgedAt；重复确认幂等', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const { storeId } = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: pid(), storeName: '店 X' });
    await unbindStore(deps(env), a, storeId, { deleteData: true }, new Date(Date.now() - 31 * 86_400_000));
    expect(await requestDuePurges(env.deps.db, env.deps.redis)).toBeGreaterThanOrEqual(1);
    expect((await env.deps.db.outboxEvent.findMany({ where: { tenantId: a.scope.tenantId, type: 'store.purge' } })).map((e) => e.payload)).toEqual([{ storeId, tenantId: a.scope.tenantId }]);

    const acker = new DbPurgeAcker(env.deps.db);
    const purged = async () => (await env.deps.db.store.findFirst({ where: { tenantId: a.scope.tenantId, id: storeId } }))?.purgedAt;
    await acker.purgeAck(a.scope.tenantId, storeId, 'ingest');
    await acker.purgeAck(a.scope.tenantId, storeId, 'costs');
    await acker.purgeAck(a.scope.tenantId, storeId, 'costs');
    expect(await purged()).toBeNull();
    await acker.purgeAck(a.scope.tenantId, storeId, 'profit');
    expect(await purged()).toBeNull();
    await acker.purgeAck(a.scope.tenantId, storeId, 'diagnosis');
    expect(await purged()).not.toBeNull();
    await acker.purgeAck(a.scope.tenantId, storeId, 'profit');
    expect(await env.deps.db.auditLog.count({ where: { tenantId: a.scope.tenantId, action: 'store.purged' } })).toBe(1);
    expect((await listStores(env.deps.db, a.scope)).map((s) => s.storeId)).not.toContain(storeId);
  });

  it('跨租户：B 不能解绑、撤销删除 A 的店铺；VIEWER 不能绑定', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const b = await owner(env);
    const { storeId } = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: pid(), storeName: '店 X' });
    await expect(unbindStore(deps(env), b, storeId, { deleteData: true })).rejects.toMatchObject({ status: 404 });
    await expect(cancelStoreDelete(deps(env), b, storeId)).rejects.toMatchObject({ status: 404 });
    await expect(bindStore(deps(env), { ...a, role: 'VIEWER' }, { platform: 'PDD', platformStoreId: pid(), storeName: 'Y' })).rejects.toMatchObject({ status: 403 });
  });
});
