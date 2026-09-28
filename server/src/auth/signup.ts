import type { Db } from '../shared/db.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import type { Redis } from '../shared/redis.js';
import { acceptPendingInvitations, createTenantWithOwner, listUserTenants, type TenantSummary } from '../tenancy/tenants.js';
import type { CaptchaVerifier } from './captcha/index.js';
import type { AuthConfig } from './config.js';
import { consumeOtp, sendOtp, verifyOtp } from './otp.js';
import { encryptPhone, maskPhone, normalizePhone, phoneHash } from './phone-crypto.js';
import { createSession, setActiveTenant } from './session.js';
import type { SmsSender } from './sms/index.js';

export interface AuthDeps {
  db: Db;
  redis: Redis;
  cfg: AuthConfig;
  sms: SmsSender;
  captcha: CaptchaVerifier;
}

export interface AcceptTerms {
  termsVersion: string;
  privacyVersion: string;
}

export interface LoginResult {
  token: string;
  isNew: boolean;
  user: { id: string; nickname: string; phoneMasked: string };
  tenants: TenantSummary[];
  activeTenantId: string | null;
}

export async function requestOtp(deps: AuthDeps, raw: { phone: string; ip: string; captchaTicket?: string | null }): Promise<void> {
  const phone = normalizePhone(raw.phone);
  await sendOtp(deps, { phone, phoneHash: phoneHash(phone, deps.cfg.phoneHmacKey), ip: raw.ip, captchaTicket: raw.captchaTicket ?? null });
}

/**
 * 验证码登录（001 T020）：
 * - 先校验验证码（不作废），再按账号状态返回 TERMS_REQUIRED / USER_DISABLED，最后作废验证码：
 *   与账号状态有关的结果只给已证明持有这个手机号的人，未登录的人无法判断手机号是否已注册
 * - 新用户必须同意当前版本的服务协议和隐私政策（否则 400 TERMS_REQUIRED，此时不消耗验证码，勾选后可用同一个验证码重试）；
 *   先接受这个手机号的待处理邀请，有邀请就只加入邀请的租户，没有才新建自己的租户（US1-6、FR-002）
 * - 老用户：进入上次使用的租户；每次登录也会接受后来收到的邀请
 */
export async function loginWithOtp(
  deps: AuthDeps,
  p: { phone: string; code: string; acceptTerms?: AcceptTerms | null; ip?: string | null; userAgent?: string | null },
  now: Date = new Date(),
): Promise<LoginResult> {
  const phone = normalizePhone(p.phone);
  const hash = phoneHash(phone, deps.cfg.phoneHmacKey);
  await verifyOtp(deps.redis, hash, p.code, { consume: false });
  const existing = await deps.db.user.findUnique({ where: { phoneHash: hash } });
  const termsOk = p.acceptTerms?.termsVersion === deps.cfg.termsVersion && p.acceptTerms?.privacyVersion === deps.cfg.privacyVersion;
  if (!existing && !termsOk) {
    throw new HttpError(400, 'TERMS_REQUIRED', '请先阅读并同意服务协议和隐私政策', { termsVersion: deps.cfg.termsVersion, privacyVersion: deps.cfg.privacyVersion });
  }
  if (existing && existing.status !== 'ACTIVE') throw new HttpError(401, 'USER_DISABLED', '账号已停用');
  await consumeOtp(deps.redis, hash, p.code);
  return completeLogin(deps, { phone, hash, existing, termsOk, ip: p.ip ?? null, userAgent: p.userAgent ?? null }, now);
}

/** 手机号已通过验证之后的注册 / 登录（验证码登录、微信绑定手机号、一次性链接共用） */
export async function completeLogin(
  deps: AuthDeps,
  p: { phone: string; hash: string; existing: { id: string } | null; termsOk: boolean; ip: string | null; userAgent: string | null; tenantName?: string | null; wechatUnionId?: string | null },
  now: Date = new Date(),
): Promise<LoginResult> {
  const { userId, isNew } = await deps.db.$transaction(async (tx) => {
    let userId: string;
    let isNew = false;
    if (p.existing) {
      userId = p.existing.id;
      if (p.wechatUnionId) await tx.user.update({ where: { id: userId }, data: { wechatUnionId: p.wechatUnionId } });
    } else {
      isNew = true;
      const user = await tx.user.create({
        data: {
          phoneEnc: encryptPhone(p.phone, deps.cfg.phoneEncKey),
          phoneHash: p.hash,
          phoneMasked: maskPhone(p.phone),
          nickname: `用户${p.phone.slice(-4)}`,
          ...(p.wechatUnionId ? { wechatUnionId: p.wechatUnionId } : {}),
        },
      });
      userId = user.id;
      await tx.consentRecord.createMany({
        data: [
          { userId, docType: 'TERMS', docVersion: deps.cfg.termsVersion, ip: p.ip },
          { userId, docType: 'PRIVACY', docVersion: deps.cfg.privacyVersion, ip: p.ip },
        ],
      });
    }
    const joined = await acceptPendingInvitations(tx, userId, p.hash, now);
    if (isNew && joined.length === 0) {
      const t = await createTenantWithOwner(tx, { userId, name: p.tenantName?.trim() || `${p.phone.slice(-4)}的店铺`, planCode: deps.cfg.defaultPlan, now });
      await tx.user.update({ where: { id: userId }, data: { lastTenantId: t.id } });
    } else if (isNew && joined[0]) {
      await tx.user.update({ where: { id: userId }, data: { lastTenantId: joined[0] } });
    }
    return { userId, isNew };
  });

  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  const tenants = await listUserTenants(deps.db, userId);
  const active = tenants.find((t) => t.id === user.lastTenantId)?.id ?? tenants[0]?.id ?? null;
  const { token } = await createSession(deps.db, { userId, activeTenantId: active, ip: p.ip, userAgent: p.userAgent }, now);
  if (active && active !== user.lastTenantId) await deps.db.user.update({ where: { id: userId }, data: { lastTenantId: active } });
  return { token, isNew, user: { id: user.id, nickname: user.nickname, phoneMasked: user.phoneMasked }, tenants, activeTenantId: active };
}

/** 切换租户：必须是本人所属的租户，否则 404 */
export async function switchTenant(db: Db, s: { sessionId: string; userId: string }, tenantId: string): Promise<void> {
  const m = await db.membership.findFirst({ where: { tenantId, userId: s.userId } });
  if (!m) throw notFoundError('租户');
  await setActiveTenant(db, s.sessionId, tenantId);
  await db.user.update({ where: { id: s.userId }, data: { lastTenantId: tenantId } });
}

/** 另建一个租户并切换过去（FR-029） */
export async function createTenant(deps: Pick<AuthDeps, 'db' | 'cfg'>, s: { sessionId: string; userId: string }, name: string): Promise<{ id: string; name: string }> {
  const t = await deps.db.$transaction((tx) => createTenantWithOwner(tx, { userId: s.userId, name, planCode: deps.cfg.defaultPlan }));
  await switchTenant(deps.db, s, t.id);
  return t;
}
