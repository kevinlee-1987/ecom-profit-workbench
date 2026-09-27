import { afterAll, describe, expect, it } from 'vitest';
import { resolveSessionUser, type UserContext } from '../../../src/auth/session-resolver.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { acceptOwnershipTransfer, changeRole, invite, listMembers, removeMember, requestOwnershipTransfer } from '../../../src/tenancy/membership.js';
import { bindStore, listStores } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone, type AuthEnv } from '../auth/helpers.js';

afterAll(closeShared);

async function ctx(env: AuthEnv, token: string): Promise<UserContext> {
  return resolveSessionUser(env.deps.db, token);
}

describe('邀请成员与角色（001 US3）', () => {
  it('US3-1、US1-6：邀请手机号为管理员 → 对方首次登录只进入这个租户（不多出空租户），能改店铺设置', async () => {
    const env = await makeAuthEnv();
    const owner = await login(env, randomPhone());
    const o = await ctx(env, owner.token);
    const phone = randomPhone();
    await invite(env.deps, o, { phone, role: 'ADMIN' });
    const admin = await login(env, phone);
    expect(admin.isNew).toBe(true);
    expect(admin.tenants.map((t) => [t.id, t.role])).toEqual([[o.scope.tenantId, 'ADMIN']]);
    const a = await ctx(env, admin.token);
    await expect(bindStore(env.deps, a, { platform: 'PDD', platformStoreId: `P-${Date.now()}`, storeName: '店' })).resolves.toMatchObject({ status: 'BOUND' });
  });

  it('已注册的用户收到邀请后，下次登录自动加入；已是成员时再邀请 409', async () => {
    const env = await makeAuthEnv();
    const o = await ctx(env, (await login(env, randomPhone())).token);
    const phone = randomPhone();
    const first = await login(env, phone); // 自己已经有一个租户
    await invite(env.deps, o, { phone, role: 'VIEWER' });
    const again = await login(env, phone);
    expect(again.tenants.map((t) => t.role).sort()).toEqual(['OWNER', 'VIEWER']);
    expect(again.activeTenantId).toBe(first.activeTenantId);
    await expect(invite(env.deps, o, { phone, role: 'ADMIN' })).rejects.toMatchObject({ status: 409, code: 'ALREADY_MEMBER' });
  });

  it('US3-2：只读成员不能改（403）；US3-5：能看到全部店铺', async () => {
    const env = await makeAuthEnv();
    const o = await ctx(env, (await login(env, randomPhone())).token);
    await bindStore(env.deps, o, { platform: 'PDD', platformStoreId: `P1-${Date.now()}`, storeName: '店 1' });
    await bindStore(env.deps, o, { platform: 'PDD', platformStoreId: `P2-${Date.now()}`, storeName: '店 2' });
    const phone = randomPhone();
    await invite(env.deps, o, { phone, role: 'VIEWER' });
    const v = await ctx(env, (await login(env, phone)).token);
    expect(v.role).toBe('VIEWER');
    await expect(bindStore(env.deps, v, { platform: 'PDD', platformStoreId: 'X', storeName: 'X' })).rejects.toMatchObject({ status: 403 });
    await expect(invite(env.deps, v, { phone: randomPhone(), role: 'VIEWER' })).rejects.toMatchObject({ status: 403 });
    expect(await listStores(env.deps.db, v.scope)).toHaveLength(2);
  });

  it('US3-3、SC-003：被移除的成员下一次请求 401，他在这个租户的设备令牌同时撤销；FR-030：OWNER 不能被移除、不能改角色；ADMIN 不能移除 ADMIN', async () => {
    const env = await makeAuthEnv();
    const o = await ctx(env, (await login(env, randomPhone())).token);
    const p1 = randomPhone();
    const p2 = randomPhone();
    await invite(env.deps, o, { phone: p1, role: 'ADMIN' });
    await invite(env.deps, o, { phone: p2, role: 'ADMIN' });
    const s1 = await login(env, p1);
    const s2 = await login(env, p2);
    const a1 = await ctx(env, s1.token);
    await env.deps.db.deviceToken.create({ data: { tokenHash: `h-${Date.now()}`, tenantId: o.scope.tenantId, userId: a1.userId, deviceLabel: 'x', extensionId: 'e', expiresAt: new Date(Date.now() + 86_400_000) } });

    await expect(removeMember(env.deps, a1, o.userId)).rejects.toMatchObject({ code: 'OWNER_IMMUTABLE' });
    await expect(removeMember(env.deps, a1, s2.user.id)).rejects.toMatchObject({ status: 403 });
    await expect(changeRole(env.deps, o, o.userId, { role: 'VIEWER' })).rejects.toMatchObject({ code: 'OWNER_IMMUTABLE' });
    await expect(changeRole(env.deps, a1, s2.user.id, { role: 'VIEWER' })).rejects.toMatchObject({ status: 403 });

    await removeMember(env.deps, o, a1.userId);
    await expect(resolveSessionUser(env.deps.db, s1.token)).rejects.toMatchObject({ status: 401 });
    expect((await env.deps.db.deviceToken.findFirst({ where: { tenantId: o.scope.tenantId, userId: a1.userId } }))?.revokedReason).toBe('MEMBER_REMOVED');
    expect(await env.deps.db.auditLog.count({ where: { tenantId: o.scope.tenantId, action: 'member.remove' } })).toBe(1);
  });

  it('US3-4：转让所有权给管理员，对方确认后成为 OWNER，原 OWNER 变为 ADMIN；只能转给管理员', async () => {
    const env = await makeAuthEnv();
    const o = await ctx(env, (await login(env, randomPhone())).token);
    const pa = randomPhone();
    const pv = randomPhone();
    await invite(env.deps, o, { phone: pa, role: 'ADMIN' });
    await invite(env.deps, o, { phone: pv, role: 'VIEWER' });
    const a = await ctx(env, (await login(env, pa)).token);
    const v = await ctx(env, (await login(env, pv)).token);
    await expect(requestOwnershipTransfer(env.deps, o, { toUserId: v.userId })).rejects.toMatchObject({ code: 'TARGET_NOT_ADMIN' });
    const t = await requestOwnershipTransfer(env.deps, o, { toUserId: a.userId });
    await expect(acceptOwnershipTransfer(env.deps, v, t.id)).rejects.toMatchObject({ status: 404 });
    await acceptOwnershipTransfer(env.deps, a, t.id);
    const m = await listMembers(env.deps.db, o.scope);
    expect(Object.fromEntries(m.members.map((x) => [x.userId, x.role]))).toEqual({ [o.userId]: 'ADMIN', [a.userId]: 'OWNER', [v.userId]: 'VIEWER' });
    expect((await env.deps.db.tenant.findUnique({ where: { id: o.scope.tenantId } }))?.ownerUserId).toBe(a.userId);
    expect(m.members.every((x) => /^\d{3}\*{4}\d{4}$/.test(x.phoneMasked))).toBe(true);
  });

  it('跨租户（T031）：租户 B 的管理员不能移除租户 A 的成员', async () => {
    const env = await makeAuthEnv();
    const a = await ctx(env, (await login(env, randomPhone())).token);
    const b = await ctx(env, (await login(env, randomPhone())).token);
    const phone = randomPhone();
    await invite(env.deps, a, { phone, role: 'VIEWER' });
    const member = await login(env, phone);
    await expect(removeMember(env.deps, { ...b, role: 'ADMIN' }, member.user.id)).rejects.toMatchObject({ status: 404 });
    expect(await env.deps.db.membership.count({ where: { tenantId: a.scope.tenantId } })).toBe(2);
    expect(tenantScope(a.scope.tenantId)).toEqual(a.scope);
  });
});
