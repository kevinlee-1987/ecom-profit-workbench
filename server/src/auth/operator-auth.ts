import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { Db } from '../shared/db.js';
import { alert } from '../shared/alert.js';
import { HttpError } from '../shared/http-error.js';
import type { Redis } from '../shared/redis.js';
import type { AuthConfig } from './config.js';
import { decryptPhone, encryptPhone } from './phone-crypto.js';
import { generateToken, hashToken } from './tokens.js';
import { generateTotpSecret, verifyTotp } from './totp.js';

/**
 * 运营方鉴权（001 research R12，T052）：与卖家账号完全分开。用户名 + 密码（argon2id）+ TOTP 二次验证，
 * 独立的 Cookie `op_sid` 和 OperatorSession 表；没有通过二次验证的会话不能访问后台。
 * 这是 003 AdminAuth 的正式实现；业务接口一律不接受运营方会话（FR-027）。
 */
export const OPERATOR_SESSION_TTL_MS = 12 * 3_600_000;
const LOGIN_ATTEMPTS_PER_10_MIN = 5;

export interface OperatorDeps {
  db: Db;
  redis: Redis;
  cfg: Pick<AuthConfig, 'phoneEncKey'>;
}

const fail = () => new HttpError(401, 'INVALID_CREDENTIALS', '用户名、密码或验证码不正确');

/** 用户名不存在时也做一次 argon2 校验，响应时间不暴露用户名是否存在 */
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= argonHash('pdd-profit-operator-dummy-password'));

/** 创建运营方账号（命令行脚本使用）；返回 TOTP 密钥，只在这里出现一次 */
export async function createOperator(deps: OperatorDeps, username: string, password: string): Promise<{ id: string; totpSecret: string }> {
  if (password.length < 12) throw new Error('运营方密码至少 12 位');
  const totpSecret = generateTotpSecret();
  const op = await deps.db.operatorAccount.create({
    data: { username, passwordHash: await argonHash(password), totpSecretEnc: encryptPhone(totpSecret, deps.cfg.phoneEncKey) },
  });
  return { id: op.id, totpSecret };
}

/** 第一步：用户名 + 密码，成功后返回待二次验证的会话令牌（每个用户名 10 分钟内最多 5 次） */
export async function operatorLogin(deps: OperatorDeps, username: string, password: string, ip: string | null, now: Date = new Date()): Promise<{ token: string }> {
  const key = `rate:op-login:${username.slice(0, 64)}`;
  const n = await deps.redis.incr(key);
  if (n === 1) await deps.redis.expire(key, 600);
  if (n > LOGIN_ATTEMPTS_PER_10_MIN) throw new HttpError(429, 'RATE_LIMITED', '尝试次数太多，请 10 分钟后再试');
  const op = await deps.db.operatorAccount.findUnique({ where: { username } });
  const passwordOk = await argonVerify(op ? op.passwordHash : await dummy(), password);
  if (!op || op.status !== 'ACTIVE' || !passwordOk) throw fail();
  const token = generateToken();
  await deps.db.operatorSession.create({
    data: { tokenHash: hashToken(token), operatorId: op.id, lastSeenAt: now, expiresAt: new Date(now.getTime() + OPERATOR_SESSION_TTL_MS), ip },
  });
  return { token };
}

/** 二次验证每个运营方账号 10 分钟内最多错 5 次（跨会话计数），超过后锁定并作废当前待验证的会话 */
export const TOTP_FAILURES_PER_10_MIN = 5;

/** 第二步：TOTP；同一个验证码不能重复使用；错误次数有上限，防止暴力猜测 */
export async function operatorVerifyTotp(deps: OperatorDeps, token: string, code: string, now: Date = new Date()): Promise<void> {
  const s = await deps.db.operatorSession.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!s || s.expiresAt.getTime() <= now.getTime()) throw fail();
  const op = await deps.db.operatorAccount.findUnique({ where: { id: s.operatorId } });
  if (!op || op.status !== 'ACTIVE') throw fail();
  const failKey = `totp-fail:${op.id}`;
  const locked = async () => {
    await deps.db.operatorSession.deleteMany({ where: { id: s.id, totpVerifiedAt: null } });
    await alert(deps.redis, { code: 'OPERATOR_TOTP_LOCKED', details: { operator: op.username } });
    return new HttpError(429, 'TOTP_LOCKED', '动态码错误次数太多，请 10 分钟后重新登录');
  };
  if (Number((await deps.redis.get(failKey)) ?? '0') >= TOTP_FAILURES_PER_10_MIN) throw await locked();
  if (!verifyTotp(decryptPhone(op.totpSecretEnc, deps.cfg.phoneEncKey), code, now)) {
    const n = await deps.redis.incr(failKey);
    if (n === 1) await deps.redis.expire(failKey, 600);
    if (n >= TOTP_FAILURES_PER_10_MIN) throw await locked();
    throw fail();
  }
  if ((await deps.redis.set(`totp-used:${op.id}:${code}`, '1', 'EX', 120, 'NX')) !== 'OK') throw fail();
  await deps.db.operatorSession.update({ where: { id: s.id }, data: { totpVerifiedAt: now } });
}

/** 由 op_sid 解析运营方；必须已通过二次验证 */
export async function resolveOperator(db: Db, token: string | null, now: Date = new Date()): Promise<string> {
  if (!token) throw new HttpError(401, 'UNAUTHORIZED', '需要运营方身份');
  const s = await db.operatorSession.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!s || s.expiresAt.getTime() <= now.getTime()) throw new HttpError(401, 'UNAUTHORIZED', '需要运营方身份');
  if (!s.totpVerifiedAt) throw new HttpError(401, 'TOTP_REQUIRED', '请先完成二次验证');
  const op = await db.operatorAccount.findUnique({ where: { id: s.operatorId }, select: { status: true } });
  if (!op || op.status !== 'ACTIVE') throw new HttpError(401, 'UNAUTHORIZED', '运营方账号已停用');
  return s.operatorId;
}

export async function operatorLogout(db: Db, token: string): Promise<void> {
  await db.operatorSession.deleteMany({ where: { tokenHash: hashToken(token) } });
}

