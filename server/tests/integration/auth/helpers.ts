import { randomInt } from 'node:crypto';
import { AllowCaptchaVerifier } from '../../../src/auth/captcha/index.js';
import { loadAuthConfig } from '../../../src/auth/config.js';
import { phoneHash } from '../../../src/auth/phone-crypto.js';
import { loginWithOtp, requestOtp, type AuthDeps, type LoginResult } from '../../../src/auth/signup.js';
import { ConsoleSmsSender } from '../../../src/auth/sms/index.js';
import { ensurePlans } from '../../../src/tenancy/plans.js';
import { sharedClients } from '../ingest/helpers.js';

export { closeShared } from '../ingest/helpers.js';

export interface AuthEnv {
  deps: AuthDeps;
  sms: ConsoleSmsSender;
}

export async function makeAuthEnv(): Promise<AuthEnv> {
  const { db, redis } = sharedClients();
  await ensurePlans(db);
  const sms = new ConsoleSmsSender(false);
  return { deps: { db, redis, cfg: loadAuthConfig({ NODE_ENV: 'test' }), sms, captcha: new AllowCaptchaVerifier() }, sms };
}

/** 每个测试用不同的手机号和 IP，避免限频键互相影响 */
export const randomPhone = () => `139${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
export const randomIp = () => `10.${randomInt(0, 255)}.${randomInt(0, 255)}.${randomInt(0, 255)}`;

export const TERMS = { termsVersion: '2026-09', privacyVersion: '2026-09' };

/** 测试中跳过 60 秒冷却和每小时次数限制 */
export async function resetOtpLimits(env: AuthEnv, phone: string): Promise<void> {
  const h = phoneHash(phone, env.deps.cfg.phoneHmacKey);
  await env.deps.redis.del(`otp:cooldown:${h}`, `otp:hour:${h}`);
}

/** 发验证码并登录（新用户自动同意协议） */
export async function login(env: AuthEnv, phone: string, opts: { acceptTerms?: boolean } = {}): Promise<LoginResult> {
  await resetOtpLimits(env, phone);
  await requestOtp(env.deps, { phone, ip: randomIp() });
  const code = env.sms.sent.filter((s) => s.phone === phone).at(-1)?.code ?? '';
  return loginWithOtp(env.deps, { phone, code, acceptTerms: opts.acceptTerms === false ? null : TERMS, ip: '127.0.0.1', userAgent: 'test' });
}
