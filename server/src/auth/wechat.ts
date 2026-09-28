import { HttpError } from '../shared/http-error.js';
import { consumeOtp, verifyOtp } from './otp.js';
import { normalizePhone, phoneHash } from './phone-crypto.js';
import { completeLogin, type AcceptTerms, type AuthDeps, type LoginResult } from './signup.js';
import { generateToken, hashToken } from './tokens.js';

/**
 * 微信扫码登录（001 US2，research R6）：微信开放平台「网站应用」的授权码流程（snsapi_login）。
 * - state 同时存在 Redis（一次性，10 分钟）和浏览器 Cookie 中，回调时两者都要对上，防止登录 CSRF
 * - 手机号是账号的唯一身份：没绑定过的微信先暂存 unionid（绑定会话，10 分钟），用验证码绑定手机号后才登录
 * - 已登录用户在账号设置里发起的扫码，把微信绑到当前账号
 */
export const WECHAT_STATE_COOKIE = 'wx_state';
export const WECHAT_BIND_COOKIE = 'wx_bind';
export const WECHAT_TTL_SEC = 600;

/** 授权码换 unionid；正式实现调用微信接口，测试用替身 */
export interface WechatOAuthClient {
  exchangeCode(code: string): Promise<{ unionid: string }>;
}

export class WechatApiClient implements WechatOAuthClient {
  constructor(private readonly cfg: { appId: string; secret: string }) {}

  async exchangeCode(code: string): Promise<{ unionid: string }> {
    const url = new URL('https://api.weixin.qq.com/sns/oauth2/access_token');
    url.search = new URLSearchParams({ appid: this.cfg.appId, secret: this.cfg.secret, code, grant_type: 'authorization_code' }).toString();
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => null)) as { unionid?: unknown; errcode?: unknown } | null;
    if (!res.ok || !body || typeof body.unionid !== 'string' || !body.unionid) {
      throw new HttpError(502, 'WECHAT_EXCHANGE_FAILED', '微信授权失败，请重新扫码');
    }
    return { unionid: body.unionid };
  }
}

export type WechatDeps = AuthDeps & { wechat: WechatOAuthClient };

const stateKey = (state: string) => `wechat:state:${hashToken(state)}`;
const bindKey = (token: string) => `wechat:bind:${hashToken(token)}`;

function assertEnabled(deps: AuthDeps): { appId: string; redirectUri: string } {
  const w = deps.cfg.wechat;
  if (!w.enabled || !w.appId || !w.redirectUri) throw new HttpError(404, 'NOT_FOUND', '微信登录暂未开放');
  return { appId: w.appId, redirectUri: w.redirectUri };
}

/** 生成扫码地址；bindUserId 表示已登录用户在设置里绑定微信 */
export async function wechatStart(deps: AuthDeps, opts: { bindUserId?: string | null } = {}): Promise<{ url: string; state: string }> {
  const { appId, redirectUri } = assertEnabled(deps);
  const state = generateToken();
  await deps.redis.set(stateKey(state), JSON.stringify({ bindUserId: opts.bindUserId ?? null }), 'EX', WECHAT_TTL_SEC);
  const q = new URLSearchParams({ appid: appId, redirect_uri: redirectUri, response_type: 'code', scope: 'snsapi_login', state });
  return { url: `https://open.weixin.qq.com/connect/qrconnect?${q.toString()}#wechat_redirect`, state };
}

export type WechatCallbackResult =
  | { kind: 'login'; login: LoginResult }
  | { kind: 'bind-phone'; bindToken: string }
  | { kind: 'bound' };

export async function wechatCallback(
  deps: WechatDeps,
  p: { code: string; state: string; cookieState: string | null; ip: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<WechatCallbackResult> {
  assertEnabled(deps);
  if (!p.state || !p.cookieState || p.state !== p.cookieState) throw new HttpError(400, 'STATE_MISMATCH', '登录已过期，请重新扫码');
  const saved = await deps.redis.getdel(stateKey(p.state));
  if (!saved) throw new HttpError(400, 'STATE_MISMATCH', '登录已过期，请重新扫码');
  const { bindUserId } = JSON.parse(saved) as { bindUserId: string | null };
  const { unionid } = await deps.wechat.exchangeCode(p.code);
  const owner = await deps.db.user.findUnique({ where: { wechatUnionId: unionid } });

  if (bindUserId) {
    if (owner && owner.id !== bindUserId) throw new HttpError(409, 'WECHAT_ALREADY_BOUND', '这个微信已绑定其他账号，请先在那个账号里解绑');
    await deps.db.user.update({ where: { id: bindUserId }, data: { wechatUnionId: unionid } });
    return { kind: 'bound' };
  }
  if (owner) {
    if (owner.status !== 'ACTIVE') throw new HttpError(401, 'USER_DISABLED', '账号已停用');
    // 老用户不会新建账号，phone 不会被用到
    const login = await completeLogin(deps, { phone: '', hash: owner.phoneHash, existing: owner, termsOk: true, ip: p.ip, userAgent: p.userAgent }, now);
    return { kind: 'login', login };
  }
  const bindToken = generateToken();
  await deps.redis.set(bindKey(bindToken), unionid, 'EX', WECHAT_TTL_SEC);
  return { kind: 'bind-phone', bindToken };
}

/** 第一次扫码后绑定手机号（US2-1）：手机号已注册 → 把微信绑到已有账号；否则按验证码登录的规则注册 */
export async function wechatBindPhone(
  deps: AuthDeps,
  p: { bindToken: string | null; phone: string; code: string; acceptTerms?: AcceptTerms | null; ip: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<LoginResult> {
  assertEnabled(deps);
  const unionid = p.bindToken ? await deps.redis.get(bindKey(p.bindToken)) : null;
  if (!p.bindToken || !unionid) throw new HttpError(410, 'BIND_EXPIRED', '绑定已超时，请重新扫码');
  const phone = normalizePhone(p.phone);
  const hash = phoneHash(phone, deps.cfg.phoneHmacKey);
  // 先校验验证码再看账号状态，防止用一个绑定令牌反复试探手机号是否已注册、是否绑了微信（同 loginWithOtp）
  await verifyOtp(deps.redis, hash, p.code, { consume: false });
  const existing = await deps.db.user.findUnique({ where: { phoneHash: hash } });
  const termsOk = p.acceptTerms?.termsVersion === deps.cfg.termsVersion && p.acceptTerms?.privacyVersion === deps.cfg.privacyVersion;
  if (!existing && !termsOk) {
    throw new HttpError(400, 'TERMS_REQUIRED', '请先阅读并同意服务协议和隐私政策', { termsVersion: deps.cfg.termsVersion, privacyVersion: deps.cfg.privacyVersion });
  }
  if (existing && existing.status !== 'ACTIVE') throw new HttpError(401, 'USER_DISABLED', '账号已停用');
  if (existing?.wechatUnionId && existing.wechatUnionId !== unionid) {
    throw new HttpError(409, 'PHONE_HAS_WECHAT', '这个手机号已绑定其他微信，请用手机验证码登录后在账号设置里解绑');
  }
  const taken = await deps.db.user.findUnique({ where: { wechatUnionId: unionid } });
  if (taken && taken.id !== existing?.id) throw new HttpError(409, 'WECHAT_ALREADY_BOUND', '这个微信已绑定其他账号');
  await consumeOtp(deps.redis, hash, p.code);
  const r = await completeLogin(deps, { phone, hash, existing, termsOk, ip: p.ip, userAgent: p.userAgent, wechatUnionId: unionid }, now);
  await deps.redis.del(bindKey(p.bindToken));
  return r;
}

/** 解绑微信（US2-3）：之后再用这个微信扫码，按没绑定过的微信处理 */
export async function wechatUnbind(deps: Pick<AuthDeps, 'db'>, userId: string): Promise<void> {
  await deps.db.user.update({ where: { id: userId }, data: { wechatUnionId: null } });
}
