import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { loadAuthConfig } from '../../../src/auth/config.js';
import { requestOtp } from '../../../src/auth/signup.js';
import { wechatBindPhone, wechatCallback, wechatStart, wechatUnbind, type WechatDeps } from '../../../src/auth/wechat.js';
import { MockWechatClient } from '../../fixtures/auth/mock-wechat.js';
import { closeShared, login, makeAuthEnv, randomIp, randomPhone, resetOtpLimits, TERMS, type AuthEnv } from './helpers.js';

afterAll(closeShared);

const WECHAT_ENV = { NODE_ENV: 'test', AUTH_WECHAT_ENABLED: 'true', WECHAT_APPID: 'wx-test', WECHAT_SECRET: 's', WECHAT_REDIRECT_URI: 'http://localhost:3000/api/auth/wechat/callback' };

async function wechatEnv(): Promise<{ env: AuthEnv; deps: WechatDeps; wx: MockWechatClient }> {
  const env = await makeAuthEnv();
  const wx = new MockWechatClient();
  const deps: WechatDeps = { ...env.deps, cfg: loadAuthConfig(WECHAT_ENV), wechat: wx };
  return { env: { ...env, deps }, deps, wx };
}

/** 扫码一次：start → 微信回调 */
async function scan(deps: WechatDeps, wx: MockWechatClient, unionid: string, bindUserId?: string) {
  const { state } = await wechatStart(deps, { bindUserId: bindUserId ?? null });
  return wechatCallback(deps, { code: wx.issue(unionid), state, cookieState: state, ip: '127.0.0.1', userAgent: 'test' });
}

async function sendCode(env: AuthEnv, phone: string): Promise<string> {
  await resetOtpLimits(env, phone);
  await requestOtp(env.deps, { phone, ip: randomIp() });
  return env.sms.sent.filter((s) => s.phone === phone).at(-1)?.code ?? '';
}

describe('微信扫码登录（001 US2）', () => {
  it('US2-1 新手机号：第一次扫码要求绑定手机号，绑定后进入新租户；US2-2 再扫码直接登录', async () => {
    const { env, deps, wx } = await wechatEnv();
    const unionid = `u-${randomUUID()}`;
    const first = await scan(deps, wx, unionid);
    expect(first.kind).toBe('bind-phone');
    if (first.kind !== 'bind-phone') return;
    const phone = randomPhone();
    const code = await sendCode(env, phone);
    await expect(wechatBindPhone(deps, { bindToken: first.bindToken, phone, code, acceptTerms: null, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'TERMS_REQUIRED' });
    const r = await wechatBindPhone(deps, { bindToken: first.bindToken, phone, code, acceptTerms: TERMS, ip: null, userAgent: null });
    expect(r.isNew).toBe(true);
    expect(r.tenants).toHaveLength(1);

    const again = await scan(deps, wx, unionid);
    expect(again).toMatchObject({ kind: 'login', login: { isNew: false, user: { id: r.user.id }, activeTenantId: r.activeTenantId } });
    // 绑定会话只能用一次
    await expect(wechatBindPhone(deps, { bindToken: first.bindToken, phone, code, acceptTerms: TERMS, ip: null, userAgent: null })).rejects.toMatchObject({ status: 410 });
  });

  it('US2-1 已注册的手机号：微信绑到已有账号，不新建账号', async () => {
    const { env, deps, wx } = await wechatEnv();
    const phone = randomPhone();
    const existing = await login(env, phone);
    const unionid = `u-${randomUUID()}`;
    const first = await scan(deps, wx, unionid);
    if (first.kind !== 'bind-phone') throw new Error('应要求绑定手机号');
    const code = await sendCode(env, phone);
    const r = await wechatBindPhone(deps, { bindToken: first.bindToken, phone, code, ip: null, userAgent: null });
    expect(r).toMatchObject({ isNew: false, user: { id: existing.user.id } });
    expect(r.tenants.map((t) => t.id)).toEqual(existing.tenants.map((t) => t.id));
  });

  it('账号枚举：绑定手机号时验证码不对，已注册 / 未注册 / 已绑其他微信的手机号结果相同；验证码正确才提示 PHONE_HAS_WECHAT', async () => {
    const { env, deps, wx } = await wechatEnv();
    const plain = randomPhone();
    await login(env, plain);
    const withWx = randomPhone();
    const w = await login(env, withWx);
    expect(await scan(deps, wx, `u-${randomUUID()}`, w.user.id)).toEqual({ kind: 'bound' });
    const fresh = randomPhone();
    const first = await scan(deps, wx, `u-${randomUUID()}`);
    if (first.kind !== 'bind-phone') throw new Error('应要求绑定手机号');
    const probe = async (phone: string) => {
      const e = (await wechatBindPhone(deps, { bindToken: first.bindToken, phone, code: '000000', acceptTerms: null, ip: null, userAgent: null }).catch((x: unknown) => x)) as { status: number; code: string; message: string };
      return { status: e.status, code: e.code, message: e.message };
    };
    for (const p of [plain, withWx]) await resetOtpLimits(env, p);
    const r = await Promise.all([plain, withWx, fresh].map(probe));
    expect(r[0]).toEqual({ status: 401, code: 'OTP_INVALID', message: '验证码已失效，请重新获取' });
    expect(r[1]).toEqual(r[0]);
    expect(r[2]).toEqual(r[0]);

    const code = await sendCode(env, withWx);
    await expect(wechatBindPhone(deps, { bindToken: first.bindToken, phone: withWx, code, ip: null, userAgent: null })).rejects.toMatchObject({ status: 409, code: 'PHONE_HAS_WECHAT' });
  });

  it('US2-3 解绑后再扫码，当作没绑定过的微信；已登录用户可以在设置里绑定微信', async () => {
    const { env, deps, wx } = await wechatEnv();
    const me = await login(env, randomPhone());
    const unionid = `u-${randomUUID()}`;
    expect(await scan(deps, wx, unionid, me.user.id)).toEqual({ kind: 'bound' });
    expect(await scan(deps, wx, unionid)).toMatchObject({ kind: 'login', login: { user: { id: me.user.id } } });

    // 同一个微信不能再绑到别的账号
    const other = await login(env, randomPhone());
    await expect(scan(deps, wx, unionid, other.user.id)).rejects.toMatchObject({ status: 409, code: 'WECHAT_ALREADY_BOUND' });

    await wechatUnbind(deps, me.user.id);
    expect((await scan(deps, wx, unionid)).kind).toBe('bind-phone');
  });

  it('state 与 Cookie 不一致、或已经用过时拒绝；停用的账号不能扫码登录', async () => {
    const { env, deps, wx } = await wechatEnv();
    const { state } = await wechatStart(deps);
    await expect(wechatCallback(deps, { code: wx.issue('x'), state, cookieState: 'other', ip: null, userAgent: null })).rejects.toMatchObject({ status: 400, code: 'STATE_MISMATCH' });
    await expect(wechatCallback(deps, { code: wx.issue('x'), state, cookieState: null, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'STATE_MISMATCH' });
    // 第一次对上的 state 消费后不能再用
    const unionid = `u-${randomUUID()}`;
    const ok = await wechatStart(deps);
    await wechatCallback(deps, { code: wx.issue(unionid), state: ok.state, cookieState: ok.state, ip: null, userAgent: null });
    await expect(wechatCallback(deps, { code: wx.issue(unionid), state: ok.state, cookieState: ok.state, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'STATE_MISMATCH' });

    const me = await login(env, randomPhone());
    await scan(deps, wx, `u-${randomUUID()}`, me.user.id);
    const u = await deps.db.user.update({ where: { id: me.user.id }, data: { status: 'DISABLED' } });
    await expect(scan(deps, wx, u.wechatUnionId ?? '')).rejects.toMatchObject({ status: 401, code: 'USER_DISABLED' });
  });

  it('AUTH_WECHAT_ENABLED = false 时入口返回 404', async () => {
    const env = await makeAuthEnv();
    await expect(wechatStart(env.deps)).rejects.toMatchObject({ status: 404 });
    const deps: WechatDeps = { ...env.deps, wechat: new MockWechatClient() };
    await expect(wechatCallback(deps, { code: 'c', state: 's', cookieState: 's', ip: null, userAgent: null })).rejects.toMatchObject({ status: 404 });
    await expect(wechatBindPhone(env.deps, { bindToken: 't', phone: randomPhone(), code: '000000', ip: null, userAgent: null })).rejects.toMatchObject({ status: 404 });
  });
});
