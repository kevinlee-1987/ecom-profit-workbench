import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { issueDeviceToken, resolveDeviceToken } from '../../../src/auth/device-token.js';
import { resolveSession, resolveSessionUser, type UserContext } from '../../../src/auth/session-resolver.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { invite } from '../../../src/tenancy/membership.js';
import { DbPurgeAcker, requestDuePurges } from '../../../src/tenancy/purge.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { bindStore, transferStore, unbindStore } from '../../../src/tenancy/store.js';
import { cancelTenantDelete, requestDueTenantPurges, requestTenantDelete } from '../../../src/tenancy/tenant-delete.js';
import { closeShared, login, makeAuthEnv, randomPhone, type AuthEnv } from '../auth/helpers.js';

afterAll(closeShared);

const DAY = 86_400_000;
const pid = () => `PDD-${randomUUID().slice(0, 8)}`;
const deps = (env: AuthEnv) => ({ db: env.deps.db, redis: env.deps.redis });

async function owner(env: AuthEnv) {
  const r = await login(env, randomPhone());
  const ctx: UserContext = { scope: tenantScope(r.activeTenantId ?? ''), userId: r.user.id, role: 'OWNER', via: 'session' };
  return { r, ctx };
}

describe('注销租户（001 T057）', () => {
  it('只有所有者能申请；申请后店铺进入待删除、业务接口拒绝（会话和插件令牌），所有者 30 天内可以撤销', async () => {
    const env = await makeAuthEnv();
    const { r, ctx } = await owner(env);
    const lookup = new DbStoreBindingLookup(env.deps.db);
    const { storeId } = await bindStore(deps(env), ctx, { platform: 'PDD', platformStoreId: pid(), storeName: '店 A' });
    const { storeId: early } = await bindStore(deps(env), ctx, { platform: 'PDD', platformStoreId: pid(), storeName: '店 B' });
    await unbindStore(deps(env), ctx, early, { deleteData: true }); // 之前单独申请删除的店铺
    const device = await issueDeviceToken(env.deps.db, { extensionIds: ['ext-test'] }, r.user.id, { tenantId: ctx.scope.tenantId, deviceLabel: '电脑', extensionId: 'ext-test' });

    await expect(requestTenantDelete(env.deps.db, { ...ctx, role: 'ADMIN' })).rejects.toMatchObject({ status: 403 });
    const now = new Date();
    const { deleteAfter } = await requestTenantDelete(env.deps.db, ctx, now);
    expect(Date.parse(deleteAfter) - now.getTime()).toBe(30 * DAY);
    await expect(requestTenantDelete(env.deps.db, ctx)).rejects.toMatchObject({ status: 409 });
    expect(await lookup.getBinding(ctx.scope, storeId)).toBeNull();
    await expect(resolveSessionUser(env.deps.db, r.token)).rejects.toMatchObject({ status: 403, code: 'TENANT_PENDING_DELETE' });
    await expect(resolveDeviceToken(env.deps.db, device.token)).rejects.toMatchObject({ code: 'TENANT_PENDING_DELETE' });
    expect((await resolveSession(env.deps.db, r.token)).tenantId).toBe(ctx.scope.tenantId); // 会话本身还在，用于撤销
    expect(await env.deps.db.auditLog.count({ where: { tenantId: ctx.scope.tenantId, action: 'tenant.delete_request' } })).toBe(1);
    expect(await env.deps.db.notification.count({ where: { tenantId: ctx.scope.tenantId, type: 'DELETE_SCHEDULED' } })).toBe(2);

    await cancelTenantDelete(env.deps.db, ctx);
    await resolveSessionUser(env.deps.db, r.token);
    expect(await lookup.getBinding(ctx.scope, storeId)).toMatchObject({ status: 'UNBOUND' });
    expect(await lookup.getBinding(ctx.scope, early)).toBeNull(); // 单独申请删除的店铺保持原计划
    await expect(cancelTenantDelete(env.deps.db, ctx)).rejects.toMatchObject({ status: 409 });
  });

  it('到期后：全部店铺（含已转出的）发出 store.purge；都清除完后发出 tenant.purge；各模块确认后删除成员等租户级数据，审计保留', async () => {
    const env = await makeAuthEnv();
    const { r, ctx } = await owner(env);
    const other = await owner(env);
    const x = pid();
    const { storeId: moved } = await bindStore(deps(env), ctx, { platform: 'PDD', platformStoreId: x, storeName: '转出的店' });
    await transferStore(deps(env), other.ctx, { platform: 'PDD', platformStoreId: x, confirm: true });
    const { storeId: kept } = await bindStore(deps(env), ctx, { platform: 'PDD', platformStoreId: pid(), storeName: '店' });
    const memberPhone = randomPhone();
    await invite(env.deps, ctx, { phone: memberPhone, role: 'VIEWER' });
    const member = await login(env, memberPhone);

    const t0 = new Date(Date.now() - 31 * DAY);
    await requestTenantDelete(env.deps.db, ctx, t0);
    await expect(cancelTenantDelete(env.deps.db, ctx)).rejects.toMatchObject({ status: 409 }); // 已过期限

    const since = new Date();
    await requestDuePurges(env.deps.db, env.deps.redis);
    const purges = await env.deps.db.outboxEvent.findMany({ where: { tenantId: ctx.scope.tenantId, type: 'store.purge', createdAt: { gte: since } } });
    expect(purges.map((e) => (e.payload as { storeId: string }).storeId).sort()).toEqual([kept, moved].sort());
    expect(await requestDueTenantPurges(env.deps.db)).toBe(0); // 店铺还没清除完

    const acker = new DbPurgeAcker(env.deps.db);
    for (const s of [kept, moved]) for (const m of ['ingest', 'costs', 'profit', 'diagnosis'] as const) await acker.purgeAck(ctx.scope.tenantId, s, m);
    const tenantPurges = () => env.deps.db.outboxEvent.count({ where: { tenantId: ctx.scope.tenantId, type: 'tenant.purge' } });
    await requestDueTenantPurges(env.deps.db);
    expect(await tenantPurges()).toBe(1);

    await acker.purgeAck(ctx.scope.tenantId, null, 'ingest');
    await acker.purgeAck(ctx.scope.tenantId, null, 'costs');
    expect((await env.deps.db.tenant.findUniqueOrThrow({ where: { id: ctx.scope.tenantId } })).purgedAt).toBeNull();
    await acker.purgeAck(ctx.scope.tenantId, null, 'profit');
    expect((await env.deps.db.tenant.findUniqueOrThrow({ where: { id: ctx.scope.tenantId } })).purgedAt).toBeNull();
    await acker.purgeAck(ctx.scope.tenantId, null, 'diagnosis');
    await acker.purgeAck(ctx.scope.tenantId, null, 'diagnosis'); // 重复确认幂等

    expect((await env.deps.db.tenant.findUniqueOrThrow({ where: { id: ctx.scope.tenantId } })).purgedAt).not.toBeNull();
    const m = await env.deps.db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "Membership" WHERE "tenantId" = ${ctx.scope.tenantId}`;
    expect(Number(m[0]?.n)).toBe(0);
    expect(await env.deps.db.auditLog.count({ where: { tenantId: ctx.scope.tenantId, action: 'tenant.purged' } })).toBe(1);
    expect(await env.deps.db.auditLog.count({ where: { tenantId: ctx.scope.tenantId, action: 'tenant.delete_request' } })).toBe(1);
    for (const tok of [r.token, member.token]) expect((await resolveSession(env.deps.db, tok)).tenantId).toBeNull();
    // 不会再次发出
    await requestDueTenantPurges(env.deps.db);
    expect(await tenantPurges()).toBe(1);
  });
});
