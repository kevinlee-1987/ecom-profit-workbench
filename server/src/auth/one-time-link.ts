import { z } from 'zod';
import { writeAudit } from '../shared/audit.js';
import { HttpError } from '../shared/http-error.js';
import { decryptPhone, encryptPhone, maskPhone, normalizePhone, phoneHash } from './phone-crypto.js';
import { completeLogin, type AcceptTerms, type AuthDeps, type LoginResult } from './signup.js';
import { generateToken, hashToken } from './tokens.js';

/**
 * 一次性登录链接（001 research R7，T053）：内测期间短信资质就绪前使用。24 小时有效、只能使用一次；
 * 打开后先显示协议页，用户本人勾选同意才建立会话；运营方勾选的「已线下沟通」只记入审计，不代替本人同意。
 */
export const LINK_TTL_MS = 24 * 3_600_000;

const issueBody = z.object({ phone: z.string().min(1).max(20), tenantName: z.string().trim().max(40).optional(), consentConfirmed: z.literal(true) });

export async function issueLoginLink(deps: AuthDeps, operatorId: string, body: unknown, now: Date = new Date()): Promise<{ url: string; expiresAt: string }> {
  if (!deps.cfg.oneTimeLinkEnabled) throw new HttpError(404, 'NOT_FOUND', '一次性登录链接已关闭');
  const p = issueBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写手机号，并确认已与对方线下沟通');
  const phone = normalizePhone(p.data.phone);
  // 只用于还没有账号的种子用户：已注册的手机号发链接等于绕过验证码直接登录别人的账号
  if (await deps.db.user.findUnique({ where: { phoneHash: phoneHash(phone, deps.cfg.phoneHmacKey) }, select: { id: true } })) {
    throw new HttpError(409, 'USER_EXISTS', '该手机号已注册，请让用户用验证码登录');
  }
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  await deps.db.$transaction(async (tx) => {
    const link = await tx.oneTimeLoginLink.create({
      data: {
        tokenHash: hashToken(token),
        phoneHash: phoneHash(phone, deps.cfg.phoneHmacKey),
        phoneEnc: encryptPhone(phone, deps.cfg.phoneEncKey),
        tenantName: p.data.tenantName || null,
        createdByOperatorId: operatorId,
        expiresAt,
      },
    });
    await writeAudit(tx, { actorType: 'OPERATOR', actorId: operatorId, action: 'login_link.issue', targetType: 'OneTimeLoginLink', targetId: link.id, after: { phone: maskPhone(phone), consentConfirmedOffline: true } });
  });
  return { url: `${deps.cfg.publicOrigin}/login/link?t=${token}`, expiresAt: expiresAt.toISOString() };
}

/** 用户本人勾选同意后使用链接：已使用或已过期 → 410 LINK_EXPIRED（页面显示「链接已失效，请联系客服」） */
export async function consumeLoginLink(
  deps: AuthDeps,
  p: { token: string; acceptTerms: AcceptTerms | null; ip: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<LoginResult> {
  if (!deps.cfg.oneTimeLinkEnabled) throw new HttpError(404, 'NOT_FOUND', '一次性登录链接已关闭');
  const termsOk = p.acceptTerms?.termsVersion === deps.cfg.termsVersion && p.acceptTerms?.privacyVersion === deps.cfg.privacyVersion;
  if (!termsOk) throw new HttpError(400, 'TERMS_REQUIRED', '请先阅读并同意服务协议和隐私政策', { termsVersion: deps.cfg.termsVersion, privacyVersion: deps.cfg.privacyVersion });
  // 原子地占用：只有第一次能把 usedAt 从空改为现在
  const link = await deps.db.oneTimeLoginLink.findUnique({ where: { tokenHash: hashToken(p.token) } });
  const expired = () => new HttpError(410, 'LINK_EXPIRED', '链接已失效，请联系客服');
  if (!link || link.expiresAt.getTime() <= now.getTime()) throw expired();
  const res = await deps.db.oneTimeLoginLink.updateMany({ where: { id: link.id, usedAt: null }, data: { usedAt: now } });
  if (res.count !== 1) throw expired();
  const phone = decryptPhone(link.phoneEnc, deps.cfg.phoneEncKey);
  const existing = await deps.db.user.findUnique({ where: { phoneHash: link.phoneHash } });
  // 发放之后才注册的手机号同样不能用链接登录
  if (existing) throw new HttpError(409, 'USER_EXISTS', '该手机号已注册，请用验证码登录');
  const r = await completeLogin(deps, { phone, hash: link.phoneHash, existing: null, termsOk, ip: p.ip, userAgent: p.userAgent, tenantName: link.tenantName }, now);
  await deps.db.oneTimeLoginLink.update({ where: { id: link.id }, data: { createdUserId: r.user.id } });
  return r;
}
