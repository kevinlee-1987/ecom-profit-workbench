import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../shared/http-error.js';
import type { Redis } from '../shared/redis.js';
import type { CaptchaVerifier } from './captcha/index.js';
import type { SmsSender } from './sms/index.js';

/**
 * 短信验证码（001 research R5，T017）：
 * - `otp:{phoneHash}` 保存 codeHash，5 分钟过期；错误次数用独立的 `otp:attempts:{phoneHash}` 原子自增（并发猜测也只能比较 5 次），输错 5 次作废
 * - 同一手机号 60 秒冷却、每小时 5 次；同一 IP 每天 20 次，超过后必须先通过人机验证（428 CAPTCHA_REQUIRED）
 */
export const OTP_TTL_SEC = 300;
export const OTP_MAX_ATTEMPTS = 5;
export const COOLDOWN_SEC = 60;
export const HOURLY_LIMIT = 5;
export const IP_DAILY_LIMIT = 20;

const keys = {
  code: (h: string) => `otp:${h}`,
  attempts: (h: string) => `otp:attempts:${h}`,
  cooldown: (h: string) => `otp:cooldown:${h}`,
  hour: (h: string) => `otp:hour:${h}`,
  ip: (ip: string, now: Date) => `otp:ip:${ip}:${new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10).replaceAll('-', '')}`,
};

const codeHash = (phoneHash: string, code: string) => createHash('sha256').update(`${phoneHash}:${code}`).digest('hex');

export interface OtpDeps {
  redis: Redis;
  sms: SmsSender;
  captcha: CaptchaVerifier;
}

export async function sendOtp(deps: OtpDeps, p: { phone: string; phoneHash: string; ip: string; captchaTicket?: string | null }, now: Date = new Date()): Promise<void> {
  const ipKey = keys.ip(p.ip || 'unknown', now);
  const ipCount = Number((await deps.redis.get(ipKey)) ?? '0');
  if (ipCount >= IP_DAILY_LIMIT) {
    if (!p.captchaTicket) throw new HttpError(428, 'CAPTCHA_REQUIRED', '请先完成人机验证');
    if (!(await deps.captcha.verify(p.captchaTicket, p.ip))) throw new HttpError(428, 'CAPTCHA_REQUIRED', '人机验证未通过，请重试');
  }
  const hourCount = Number((await deps.redis.get(keys.hour(p.phoneHash))) ?? '0');
  if (hourCount >= HOURLY_LIMIT) {
    const ttl = await deps.redis.ttl(keys.hour(p.phoneHash));
    throw new HttpError(429, 'OTP_HOURLY_LIMIT', '这个手机号一小时内发送次数太多，请稍后再试', { retryAfterSec: Math.max(ttl, 1) });
  }
  // 冷却用 SET NX 原子地占住：并发的两次发送只有一次能过
  if ((await deps.redis.set(keys.cooldown(p.phoneHash), '1', 'EX', COOLDOWN_SEC, 'NX')) !== 'OK') {
    const ttl = await deps.redis.ttl(keys.cooldown(p.phoneHash));
    throw new HttpError(429, 'OTP_COOLDOWN', '发送太频繁，请稍后再试', { retryAfterSec: Math.max(ttl, 1) });
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await deps.redis.set(keys.code(p.phoneHash), JSON.stringify({ codeHash: codeHash(p.phoneHash, code) }), 'EX', OTP_TTL_SEC);
  await deps.redis.del(keys.attempts(p.phoneHash));
  if ((await deps.redis.incr(keys.hour(p.phoneHash))) === 1) await deps.redis.expire(keys.hour(p.phoneHash), 3600);
  if ((await deps.redis.incr(ipKey)) === 1) await deps.redis.expire(ipKey, 86_400);
  await deps.sms.sendOtp(p.phone, code);
}

/** 保存的 codeHash 与输入的验证码是否一致（定长比较） */
function sameCode(raw: string, phoneHash: string, code: string): boolean {
  const stored = JSON.parse(raw) as { codeHash: string };
  const a = Buffer.from(stored.codeHash, 'hex');
  const b = Buffer.from(codeHash(phoneHash, code.trim()), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 校验验证码：成功后作废（只能用一次）；错误时返回剩余次数，第 5 次错误后作废。
 * 先原子地给错误次数计数器加 1 再比较：并发请求各自拿到不同的序号，超过 5 的直接拒绝，不会被并发绕过。
 *
 * `consume: false`：校验通过后先不作废（错误次数清零），调用方判断完账号状态再调用 consumeOtp。
 * 登录类接口必须先校验验证码、再返回「需要同意协议 / 账号已停用 / 已被占用」等与账号状态有关的结果，
 * 否则未登录的人不需要验证码就能判断某个手机号是否已注册（账号枚举）。
 */
export async function verifyOtp(redis: Redis, phoneHash: string, code: string, opts: { consume?: boolean } = {}): Promise<void> {
  const key = keys.code(phoneHash);
  const aKey = keys.attempts(phoneHash);
  const raw = await redis.get(key);
  if (!raw) throw new HttpError(401, 'OTP_INVALID', '验证码已失效，请重新获取', { remaining: 0 });
  const n = await redis.incr(aKey);
  if (n === 1) await redis.expire(aKey, OTP_TTL_SEC);
  const tooMany = async () => {
    await redis.del(key, aKey);
    return new HttpError(401, 'OTP_INVALID', '验证码错误次数太多，请重新获取', { remaining: 0 });
  };
  if (n > OTP_MAX_ATTEMPTS) throw await tooMany();
  if (sameCode(raw, phoneHash, code)) {
    if (opts.consume === false) await redis.del(aKey);
    else await redis.del(key, aKey);
    return;
  }
  if (n >= OTP_MAX_ATTEMPTS) throw await tooMany();
  throw new HttpError(401, 'OTP_INVALID', '验证码不正确', { remaining: OTP_MAX_ATTEMPTS - n });
}

/** 作废已经用 verifyOtp(…, { consume: false }) 校验通过的验证码；GETDEL 原子取走，并发的两个请求只有一个能成功 */
export async function consumeOtp(redis: Redis, phoneHash: string, code: string): Promise<void> {
  const raw = await redis.getdel(keys.code(phoneHash));
  await redis.del(keys.attempts(phoneHash));
  if (!raw || !sameCode(raw, phoneHash, code)) throw new HttpError(401, 'OTP_INVALID', '验证码已失效，请重新获取', { remaining: 0 });
}
