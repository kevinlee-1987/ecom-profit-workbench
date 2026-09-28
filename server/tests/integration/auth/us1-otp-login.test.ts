import { afterAll, describe, expect, it } from 'vitest';
import { resolveRequestUser } from '../../../src/auth/request-auth.js';
import { resolveSession, resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { revokeAllForUser, revokeSession, SESSION_TTL_MS, TOUCH_INTERVAL_MS, validateSession } from '../../../src/auth/session.js';
import { createTenant, loginWithOtp, requestOtp, switchTenant } from '../../../src/auth/signup.js';
import { getCurrentPlan } from '../../../src/tenancy/plans.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, login, makeAuthEnv, randomIp, randomPhone, resetOtpLimits } from './helpers.js';

afterAll(closeShared);

describe('验证码注册与登录（001 US1）', () => {
  it('US1-1：新手机号注册 → 创建用户、协议同意记录、租户（成为 OWNER，套餐为默认套餐）、会话；手机号只存密文、哈希和脱敏值', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    const r = await login(env, phone);
    expect(r.isNew).toBe(true);
    expect(r.user.phoneMasked).toBe(`${phone.slice(0, 3)}****${phone.slice(-4)}`);
    expect(r.tenants).toEqual([{ id: r.activeTenantId, name: `${phone.slice(-4)}的店铺`, role: 'OWNER', status: 'ACTIVE' }]);
    const user = await env.deps.db.user.findUniqueOrThrow({ where: { id: r.user.id } });
    expect(JSON.stringify(user)).not.toContain(phone);
    expect(await env.deps.db.consentRecord.count({ where: { userId: r.user.id } })).toBe(2);
    expect((await getCurrentPlan(env.deps.db, tenantScope(r.activeTenantId ?? ''))).code).toBe('BETA');
    expect(await env.deps.db.auditLog.count({ where: { tenantId: r.activeTenantId, action: 'tenant.create' } })).toBe(1);

    const who = await resolveSessionUser(env.deps.db, r.token);
    expect(who).toMatchObject({ userId: r.user.id, role: 'OWNER', via: 'session', scope: { tenantId: r.activeTenantId } });
  });

  it('新用户没有同意协议 → 400 TERMS_REQUIRED，且验证码不被消耗；协议版本不对同样拒绝', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    await requestOtp(env.deps, { phone, ip: randomIp() });
    const code = env.sms.sent.at(-1)?.code ?? '';
    await expect(loginWithOtp(env.deps, { phone, code })).rejects.toMatchObject({ status: 400, code: 'TERMS_REQUIRED' });
    await expect(loginWithOtp(env.deps, { phone, code, acceptTerms: { termsVersion: 'old', privacyVersion: '2026-09' } })).rejects.toMatchObject({ code: 'TERMS_REQUIRED' });
    await expect(loginWithOtp(env.deps, { phone, code, acceptTerms: { termsVersion: '2026-09', privacyVersion: '2026-09' } })).resolves.toMatchObject({ isNew: true });
  });

  it('US1-2：老用户再次登录进入原来的租户，不重复建租户；错误的验证码 401 并告知剩余次数', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    const first = await login(env, phone);
    await resetOtpLimits(env, phone);
    await requestOtp(env.deps, { phone, ip: randomIp() });
    await expect(loginWithOtp(env.deps, { phone, code: '000000' === env.sms.sent.at(-1)?.code ? '111111' : '000000' })).rejects.toMatchObject({ status: 401, code: 'OTP_INVALID', extra: { remaining: 4 } });
    const again = await loginWithOtp(env.deps, { phone, code: env.sms.sent.at(-1)?.code ?? '' });
    expect(again).toMatchObject({ isNew: false, activeTenantId: first.activeTenantId });
    expect(again.tenants).toHaveLength(1);
  });

  it('US1-7：另建租户并切换；属于多个租户时登录进入上次使用的；拥有 5 个租户后 409 TENANT_LIMIT', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    const r = await login(env, phone);
    const s = await resolveSession(env.deps.db, r.token);
    const t2 = await createTenant(env.deps, s, '第二家公司');
    expect((await resolveSessionUser(env.deps.db, r.token)).scope.tenantId).toBe(t2.id);
    for (const n of ['3', '4', '5']) await createTenant(env.deps, s, `公司${n}`);
    await expect(createTenant(env.deps, s, '公司6')).rejects.toMatchObject({ status: 409, code: 'TENANT_LIMIT' });

    await switchTenant(env.deps.db, s, r.activeTenantId ?? '');
    const again = await login(env, phone);
    expect(again.activeTenantId).toBe(r.activeTenantId);
    expect(again.tenants).toHaveLength(5);
  });

  it('会话：7 天不活动过期；10 分钟内不重复写 lastSeenAt；退出、退出所有设备后立即失效', async () => {
    const env = await makeAuthEnv();
    const r = await login(env, randomPhone());
    const s0 = await validateSession(env.deps.db, r.token);
    const t0 = s0?.lastSeenAt.getTime() ?? 0;
    const s1 = await validateSession(env.deps.db, r.token, new Date(t0 + TOUCH_INTERVAL_MS - 1000));
    expect(s1?.lastSeenAt.getTime()).toBe(t0);
    const s2 = await validateSession(env.deps.db, r.token, new Date(t0 + TOUCH_INTERVAL_MS + 1000));
    expect(s2?.lastSeenAt.getTime()).toBe(t0 + TOUCH_INTERVAL_MS + 1000);
    expect(await validateSession(env.deps.db, r.token, new Date(t0 + TOUCH_INTERVAL_MS + 1000 + SESSION_TTL_MS + 1))).toBeNull();

    const a = await login(env, randomPhone());
    await revokeSession(env.deps.db, a.token);
    await expect(resolveSessionUser(env.deps.db, a.token)).rejects.toMatchObject({ status: 401 });
    const b = await login(env, randomPhone());
    await revokeAllForUser(env.deps.db, b.user.id);
    await expect(resolveSessionUser(env.deps.db, b.token)).rejects.toMatchObject({ status: 401 });
  });
});

describe('租户隔离的基础用例（001 T015）', () => {
  it('切换到不属于自己的租户 → 404；会话里的 activeTenantId 被篡改 → 拒绝；运营方会话访问业务接口 → 401', async () => {
    const env = await makeAuthEnv();
    const a = await login(env, randomPhone());
    const b = await login(env, randomPhone());
    const sa = await resolveSession(env.deps.db, a.token);
    await expect(switchTenant(env.deps.db, sa, b.activeTenantId ?? '')).rejects.toMatchObject({ status: 404 });

    await env.deps.db.session.updateMany({ where: { id: sa.sessionId }, data: { activeTenantId: b.activeTenantId } });
    await expect(resolveSessionUser(env.deps.db, a.token)).rejects.toMatchObject({ status: 401, code: 'TENANT_ACCESS_REVOKED' });
    expect((await env.deps.db.session.findUnique({ where: { id: sa.sessionId } }))?.activeTenantId).toBeNull();

    await expect(resolveRequestUser({ db: env.deps.db }, { authorization: null, cookie: 'op_sid=abc' })).rejects.toMatchObject({ status: 401, code: 'OPERATOR_SESSION_NOT_ALLOWED' });
    await expect(resolveRequestUser({ db: env.deps.db }, { authorization: 'Bearer dev:t1:u1', cookie: null })).rejects.toMatchObject({ status: 401 }); // 没打开开发替身
    await expect(resolveRequestUser({ db: env.deps.db }, { authorization: null, cookie: `sid=${b.token}` })).resolves.toMatchObject({ userId: b.user.id });
  });

  it('账号枚举：验证码不对时，已注册、未注册、已停用的手机号得到完全相同的结果', async () => {
    const env = await makeAuthEnv();
    const active = randomPhone();
    await login(env, active);
    const disabled = randomPhone();
    const d = await login(env, disabled);
    await env.deps.db.user.update({ where: { id: d.user.id }, data: { status: 'DISABLED' } });
    const fresh = randomPhone();
    /** 用错误的验证码、不带协议登录，只取状态码、错误码、提示和附加信息 */
    const probe = async (phone: string) => {
      const sent = env.sms.sent.filter((s) => s.phone === phone).at(-1)?.code;
      const e = (await loginWithOtp(env.deps, { phone, code: sent === '000000' ? '111111' : '000000' }).catch((x: unknown) => x)) as { status: number; code: string; message: string; extra?: unknown };
      return { status: e.status, code: e.code, message: e.message, extra: e.extra };
    };
    // 没有待用的验证码
    for (const p of [active, disabled]) await resetOtpLimits(env, p);
    const none = await Promise.all([active, disabled, fresh].map(probe));
    expect(none[0]).toEqual({ status: 401, code: 'OTP_INVALID', message: '验证码已失效，请重新获取', extra: { remaining: 0 } });
    expect(none[1]).toEqual(none[0]);
    expect(none[2]).toEqual(none[0]);
    // 有待用的验证码：都是「验证码不正确」、剩余 4 次
    for (const p of [active, disabled, fresh]) {
      await resetOtpLimits(env, p);
      await requestOtp(env.deps, { phone: p, ip: randomIp() });
    }
    const pending = await Promise.all([active, disabled, fresh].map(probe));
    expect(pending[0]).toEqual({ status: 401, code: 'OTP_INVALID', message: '验证码不正确', extra: { remaining: 4 } });
    expect(pending[1]).toEqual(pending[0]);
    expect(pending[2]).toEqual(pending[0]);
  });

  it('同一个验证码并发登录两次，只有一次成功', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    await login(env, phone);
    await resetOtpLimits(env, phone);
    await requestOtp(env.deps, { phone, ip: randomIp() });
    const code = env.sms.sent.at(-1)?.code ?? '';
    const results = await Promise.allSettled([loginWithOtp(env.deps, { phone, code }), loginWithOtp(env.deps, { phone, code })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'OTP_INVALID' } });
  });

  it('停用的用户：会话立即失效（401 USER_DISABLED），也不能再登录', async () => {
    const env = await makeAuthEnv();
    const phone = randomPhone();
    const r = await login(env, phone);
    await env.deps.db.user.update({ where: { id: r.user.id }, data: { status: 'DISABLED' } });
    await expect(resolveSessionUser(env.deps.db, r.token)).rejects.toMatchObject({ code: 'USER_DISABLED' });
    await resetOtpLimits(env, phone);
    await requestOtp(env.deps, { phone, ip: randomIp() });
    await expect(loginWithOtp(env.deps, { phone, code: env.sms.sent.at(-1)?.code ?? '' })).rejects.toMatchObject({ code: 'USER_DISABLED' });
  });
});
