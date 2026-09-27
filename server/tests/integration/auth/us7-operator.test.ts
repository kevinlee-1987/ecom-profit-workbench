import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { listAuditLogs, listTenantsForOperator, setUserStatus } from '../../../src/auth/admin.service.js';
import { consumeLoginLink, issueLoginLink } from '../../../src/auth/one-time-link.js';
import { createOperator, operatorLogin, operatorVerifyTotp, resolveOperator } from '../../../src/auth/operator-auth.js';
import { resolveRequestUser } from '../../../src/auth/request-auth.js';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { totp } from '../../../src/auth/totp.js';
import { setPlan } from '../../../src/tenancy/plan-change.js';
import { getCurrentPlan } from '../../../src/tenancy/plans.js';
import { approveTransferByOperator, bindStore, transferStore } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone, TERMS, type AuthEnv } from './helpers.js';

afterAll(closeShared);

async function operator(env: AuthEnv) {
  const username = `op-${randomUUID().slice(0, 8)}`;
  const { id, totpSecret } = await createOperator(env.deps, username, 'correct horse battery staple');
  const { token } = await operatorLogin(env.deps, username, 'correct horse battery staple', '127.0.0.1');
  return { id, username, totpSecret, token };
}

describe('运营方后台（001 US7）', () => {
  it('密码 + TOTP：没过二次验证的会话不能访问后台；错误的密码、验证码拒绝；同一个验证码不能重复用', async () => {
    const env = await makeAuthEnv();
    const op = await operator(env);
    await expect(resolveOperator(env.deps.db, op.token)).rejects.toMatchObject({ status: 401, code: 'TOTP_REQUIRED' });
    await expect(operatorVerifyTotp(env.deps, op.token, '000000' === totp(op.totpSecret) ? '111111' : '000000')).rejects.toMatchObject({ status: 401 });
    const code = totp(op.totpSecret);
    await operatorVerifyTotp(env.deps, op.token, code);
    expect(await resolveOperator(env.deps.db, op.token)).toBe(op.id);
    const second = await operatorLogin(env.deps, op.username, 'correct horse battery staple', null);
    await expect(operatorVerifyTotp(env.deps, second.token, code)).rejects.toMatchObject({ status: 401 });
    await expect(operatorLogin(env.deps, op.username, 'wrong password!!', null)).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
  });

  it('二次验证 10 分钟内错 5 次锁定：待验证会话作废，正确的动态码也不再接受（跨会话计数）', async () => {
    const env = await makeAuthEnv();
    const op = await operator(env);
    const wrong = () => ('000000' === totp(op.totpSecret) ? '111111' : '000000');
    for (let i = 0; i < 4; i++) await expect(operatorVerifyTotp(env.deps, op.token, wrong())).rejects.toMatchObject({ status: 401 });
    const second = await operatorLogin(env.deps, op.username, 'correct horse battery staple', null);
    await expect(operatorVerifyTotp(env.deps, second.token, wrong())).rejects.toMatchObject({ status: 429, code: 'TOTP_LOCKED' });
    await expect(operatorVerifyTotp(env.deps, second.token, totp(op.totpSecret))).rejects.toMatchObject({ status: 401 });
    const third = await operatorLogin(env.deps, op.username, 'correct horse battery staple', null);
    await expect(operatorVerifyTotp(env.deps, third.token, totp(op.totpSecret))).rejects.toMatchObject({ status: 429, code: 'TOTP_LOCKED' });
  });

  it('US7-1：运营方修改租户套餐并写审计（操作人、前后值、原因）；租户列表只有脱敏手机号，没有经营数据', async () => {
    const env = await makeAuthEnv();
    const op = await operator(env);
    const phone = randomPhone();
    const r = await login(env, phone);
    await setPlan(env.deps.db, op.id, r.activeTenantId ?? '', { planCode: 'PAID_2', reason: '已付款' });
    expect((await getCurrentPlan(env.deps.db, { tenantId: r.activeTenantId ?? '' })).code).toBe('PAID_2');
    const logs = await listAuditLogs(env.deps.db, { tenantId: r.activeTenantId ?? '', action: 'plan.set' });
    expect(logs.items[0]).toMatchObject({ actorType: 'OPERATOR', actorId: op.id, before: { plan: 'BETA' }, after: { plan: 'PAID_2' }, reason: '已付款' });

    const list = await listTenantsForOperator(env.deps.db, { q: `${phone.slice(-4)}的店铺` });
    const row = list.items.find((t) => t.id === r.activeTenantId);
    expect(row).toMatchObject({ ownerPhone: `${phone.slice(0, 3)}****${phone.slice(-4)}`, planCode: 'PAID_2', storeCount: 0 });
    expect(Object.keys(row ?? {}).sort()).toEqual(['createdAt', 'id', 'name', 'ownerPhone', 'ownerStatus', 'ownerUserId', 'planCode', 'status', 'storeCount']);
  });

  it('US7-2：运营方会话访问业务接口一律 401（FR-027）', async () => {
    const env = await makeAuthEnv();
    const op = await operator(env);
    await operatorVerifyTotp(env.deps, op.token, totp(op.totpSecret));
    await expect(resolveRequestUser({ db: env.deps.db }, { authorization: null, cookie: `op_sid=${op.token}` })).rejects.toMatchObject({ status: 401, code: 'OPERATOR_SESSION_NOT_ALLOWED' });
    // 把运营方令牌当成卖家会话用也不行
    await expect(resolveRequestUser({ db: env.deps.db }, { authorization: null, cookie: `sid=${op.token}` })).rejects.toMatchObject({ status: 401 });
  });

  it('US7-3：冷却期内的转移由运营方批准，写入转移记录和审计', async () => {
    const env = await makeAuthEnv();
    const a = await resolveSessionUser(env.deps.db, (await login(env, randomPhone())).token);
    const b = await resolveSessionUser(env.deps.db, (await login(env, randomPhone())).token);
    const pid = `X-${randomUUID().slice(0, 6)}`;
    await bindStore(env.deps, a, { platform: 'PDD', platformStoreId: pid, storeName: 'X' });
    await transferStore(env.deps, b, { platform: 'PDD', platformStoreId: pid, confirm: true });
    await expect(transferStore(env.deps, a, { platform: 'PDD', platformStoreId: pid, confirm: true })).rejects.toMatchObject({ code: 'TRANSFER_COOLDOWN' });
    await approveTransferByOperator(env.deps, 'op-9', { platform: 'PDD', platformStoreId: pid, toTenantId: a.scope.tenantId, reason: '核实营业执照' });
    const logs = await listAuditLogs(env.deps.db, { tenantId: a.scope.tenantId, action: 'store.transfer' });
    expect(logs.items[0]).toMatchObject({ actorType: 'OPERATOR', actorId: 'op-9', reason: '核实营业执照' });
  });

  it('一次性登录链接：本人同意后登录一次；再次使用或超过 24 小时失效；功能关闭时 404；发放写审计且不含手机号明文', async () => {
    const env = await makeAuthEnv();
    const deps = { ...env.deps, cfg: { ...env.deps.cfg, oneTimeLinkEnabled: true } };
    const phone = randomPhone();
    const { url } = await issueLoginLink(deps, 'op-1', { phone, tenantName: '种子用户 A', consentConfirmed: true });
    const token = new URL(url).searchParams.get('t') ?? '';
    await expect(consumeLoginLink(deps, { token, acceptTerms: null, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'TERMS_REQUIRED' });
    const r = await consumeLoginLink(deps, { token, acceptTerms: TERMS, ip: null, userAgent: null });
    expect(r.tenants.map((t) => t.name)).toEqual(['种子用户 A']);
    await expect(consumeLoginLink(deps, { token, acceptTerms: TERMS, ip: null, userAgent: null })).rejects.toMatchObject({ status: 410 });

    const old = await issueLoginLink(deps, 'op-1', { phone: randomPhone(), consentConfirmed: true }, new Date(Date.now() - 25 * 3_600_000));
    await expect(consumeLoginLink(deps, { token: new URL(old.url).searchParams.get('t') ?? '', acceptTerms: TERMS, ip: null, userAgent: null })).rejects.toMatchObject({ status: 410 });
    await expect(issueLoginLink(deps, 'op-1', { phone: randomPhone() })).rejects.toMatchObject({ status: 400 });
    await expect(issueLoginLink(env.deps, 'op-1', { phone, consentConfirmed: true })).rejects.toMatchObject({ status: 404 });
    // 已注册的手机号不能发链接；发放后才注册的，使用时也拒绝
    await expect(issueLoginLink(deps, 'op-1', { phone, consentConfirmed: true })).rejects.toMatchObject({ status: 409, code: 'USER_EXISTS' });
    const later = randomPhone();
    const pending = await issueLoginLink(deps, 'op-1', { phone: later, consentConfirmed: true });
    await login(env, later);
    await expect(consumeLoginLink(deps, { token: new URL(pending.url).searchParams.get('t') ?? '', acceptTerms: TERMS, ip: null, userAgent: null })).rejects.toMatchObject({ status: 409, code: 'USER_EXISTS' });

    const logs = await listAuditLogs(env.deps.db, { action: 'login_link.issue' });
    expect(JSON.stringify(logs.items)).not.toContain(phone);
  });

  it('停用用户：会话和设备令牌立即失效，写审计；重新启用后可以再登录', async () => {
    const env = await makeAuthEnv();
    const r = await login(env, randomPhone());
    await setUserStatus(env.deps.db, 'op-1', r.user.id, false, { reason: '违规' });
    await expect(resolveSessionUser(env.deps.db, r.token)).rejects.toMatchObject({ status: 401 });
    expect(await env.deps.db.session.count({ where: { userId: r.user.id } })).toBe(0);
    await setUserStatus(env.deps.db, 'op-1', r.user.id, true, { reason: '申诉通过' });
    const logs = await listAuditLogs(env.deps.db, { tenantId: r.activeTenantId ?? '' });
    expect(logs.items.map((l) => l.action).filter((a) => a.startsWith('user.'))).toEqual(['user.enable', 'user.disable']);
    // 状态机只允许 ACTIVE ↔ DISABLED：重复启用、已注销账号 → 409，不写审计
    await expect(setUserStatus(env.deps.db, 'op-1', r.user.id, true, { reason: '重复' })).rejects.toMatchObject({ status: 409, code: 'INVALID_STATE' });
    await env.deps.db.user.update({ where: { id: r.user.id }, data: { status: 'DELETED' } });
    await expect(setUserStatus(env.deps.db, 'op-1', r.user.id, true, { reason: '恢复' })).rejects.toMatchObject({ status: 409 });
    await expect(setUserStatus(env.deps.db, 'op-1', r.user.id, false, { reason: '停用' })).rejects.toMatchObject({ status: 409 });
    expect((await listAuditLogs(env.deps.db, { tenantId: r.activeTenantId ?? '' })).items.filter((l) => l.action.startsWith('user.'))).toHaveLength(2);
  });
});
