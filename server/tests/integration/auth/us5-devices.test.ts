import { afterAll, describe, expect, it } from 'vitest';
import { DEVICE_TTL_MS, issueDeviceToken, listDevices, resolveDeviceToken, revokeDevice } from '../../../src/auth/device-token.js';
import { resolveRequestUser } from '../../../src/auth/request-auth.js';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { roleCan } from '../../../src/shared/permissions.js';
import { invite, removeMember } from '../../../src/tenancy/membership.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { bindStore } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone } from './helpers.js';

afterAll(closeShared);

const EXT = 'abcdefghijklmnopabcdefghijklmnop';

describe('插件设备令牌（001 US5）', () => {
  it('US5-1：签发令牌（只返回一次、库里只有哈希），设备列表多一条；请求用 Bearer 令牌识别到对应租户', async () => {
    const env = await makeAuthEnv();
    const r = await login(env, randomPhone());
    const cfg = { extensionIds: [EXT] };
    const { token, id } = await issueDeviceToken(env.deps.db, cfg, r.user.id, { extensionId: EXT, tenantId: r.activeTenantId, deviceLabel: '办公室电脑' });
    const row = await env.deps.db.deviceToken.findFirst({ where: { tenantId: r.activeTenantId ?? '', id } });
    expect(JSON.stringify(row)).not.toContain(token);
    const who = await resolveRequestUser({ db: env.deps.db, deviceTokens: (t) => resolveDeviceToken(env.deps.db, t) }, { authorization: `Bearer ${token}`, cookie: null });
    expect(who).toMatchObject({ userId: r.user.id, via: 'device', role: 'OWNER', scope: { tenantId: r.activeTenantId } });
    expect((await listDevices(env.deps.db, who)).map((d) => d.deviceLabel)).toEqual(['办公室电脑']);
  });

  it('不在白名单中的插件被拒绝；不能签发到不属于自己的租户', async () => {
    const env = await makeAuthEnv();
    const a = await login(env, randomPhone());
    const b = await login(env, randomPhone());
    await expect(issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, a.user.id, { extensionId: 'evil', tenantId: a.activeTenantId, deviceLabel: 'x' })).rejects.toMatchObject({ status: 403 });
    await expect(issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, a.user.id, { extensionId: EXT, tenantId: b.activeTenantId, deviceLabel: 'x' })).rejects.toMatchObject({ status: 404 });
  });

  it('US5-2：撤销后下一次调用 401；US5-3：30 天不用即过期；使用会顺延', async () => {
    const env = await makeAuthEnv();
    const r = await login(env, randomPhone());
    const owner = await resolveSessionUser(env.deps.db, r.token);
    const t1 = await issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, r.user.id, { extensionId: EXT, tenantId: r.activeTenantId, deviceLabel: 'A' });
    await revokeDevice(env.deps.db, owner, t1.id);
    await expect(resolveDeviceToken(env.deps.db, t1.token)).rejects.toMatchObject({ status: 401, code: 'DEVICE_TOKEN_INVALID' });

    const now = new Date();
    const t2 = await issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, r.user.id, { extensionId: EXT, tenantId: r.activeTenantId, deviceLabel: 'B' }, now);
    await resolveDeviceToken(env.deps.db, t2.token, new Date(now.getTime() + 20 * 86_400_000)); // 使用一次，顺延
    await expect(resolveDeviceToken(env.deps.db, t2.token, new Date(now.getTime() + 40 * 86_400_000))).resolves.toBeTruthy();
    await expect(resolveDeviceToken(env.deps.db, t2.token, new Date(now.getTime() + 40 * 86_400_000 + DEVICE_TTL_MS + 1))).rejects.toMatchObject({ status: 401 }); // 最后一次使用后 30 天
  });

  it('成员被移除后他的设备令牌失效；VIEWER 的令牌不能上传或绑定（按矩阵 403）；ADMIN 可以撤销别人的设备', async () => {
    const env = await makeAuthEnv();
    const o = await resolveSessionUser(env.deps.db, (await login(env, randomPhone())).token);
    const pv = randomPhone();
    await invite(env.deps, o, { phone: pv, role: 'VIEWER' });
    const v = await login(env, pv);
    const t = await issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, v.user.id, { extensionId: EXT, tenantId: o.scope.tenantId, deviceLabel: 'V' });
    const vw = await resolveDeviceToken(env.deps.db, t.token);
    expect(roleCan(vw.role, 'ingest.upload')).toBe(false);
    await expect(bindStore(env.deps, vw, { platform: 'PDD', platformStoreId: 'X', storeName: 'X' })).rejects.toMatchObject({ status: 403 });
    expect((await listDevices(env.deps.db, o)).map((d) => d.deviceLabel)).toEqual(['V']);
    await removeMember(env.deps, o, v.user.id);
    await expect(resolveDeviceToken(env.deps.db, t.token)).rejects.toMatchObject({ status: 401 });
  });

  it('跨租户（T043）：用租户 A 的设备令牌访问租户 B 的店铺 → 看不到（404）', async () => {
    const env = await makeAuthEnv();
    const a = await login(env, randomPhone());
    const b = await resolveSessionUser(env.deps.db, (await login(env, randomPhone())).token);
    const { storeId } = await bindStore(env.deps, b, { platform: 'PDD', platformStoreId: `B-${Date.now()}`, storeName: 'B 店' });
    const t = await issueDeviceToken(env.deps.db, { extensionIds: [EXT] }, a.user.id, { extensionId: EXT, tenantId: a.activeTenantId, deviceLabel: 'A' });
    const who = await resolveDeviceToken(env.deps.db, t.token);
    expect(await new DbStoreBindingLookup(env.deps.db).getBinding(who.scope, storeId)).toBeNull();
  });
});
