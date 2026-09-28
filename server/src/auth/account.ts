import { z } from 'zod';
import type { Db } from '../shared/db.js';
import { HttpError, notFoundError } from '../shared/http-error.js';
import { listUserTenants } from '../tenancy/tenants.js';
import { consumeOtp, sendOtp, verifyOtp } from './otp.js';
import { decryptPhone, encryptPhone, maskPhone, normalizePhone, phoneHash } from './phone-crypto.js';
import { revokeAllDevicesForUser } from './device-token.js';
import { revokeAllForUser } from './session.js';
import type { AuthDeps } from './signup.js';

/**
 * 账号设置（001 T056、FR-006）：昵称、更换手机号、注销账号、站内通知。
 * 这些都是用户级操作（不针对某个租户），跨租户的更新用 raw SQL，不经过租户守卫。
 */

const nicknameBody = z.object({ nickname: z.string().trim().min(1).max(30) });

export async function updateNickname(db: Db, userId: string, body: unknown): Promise<{ nickname: string }> {
  const p = nicknameBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '昵称为 1–30 个字符');
  await db.user.update({ where: { id: userId }, data: { nickname: p.data.nickname } });
  return { nickname: p.data.nickname };
}

/** 更换手机号第一步：给当前手机号发验证码（页面上只有脱敏号码，所以由服务端解密后发送） */
export async function sendCodeToCurrentPhone(deps: AuthDeps, userId: string, ip: string): Promise<void> {
  const user = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFoundError('用户');
  const phone = decryptPhone(user.phoneEnc, deps.cfg.phoneEncKey);
  await sendOtp(deps, { phone, phoneHash: user.phoneHash, ip, captchaTicket: null });
}

const changeBody = z.object({ oldCode: z.string().regex(/^\d{6}$/), newPhone: z.string().min(1).max(20), newCode: z.string().regex(/^\d{6}$/) });

/** 更换手机号：新旧两个号码都要验证；新号码不能已注册；成功后删除全部会话（需要重新登录） */
export async function changePhone(deps: AuthDeps, userId: string, body: unknown): Promise<void> {
  const p = changeBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请填写新旧手机号的验证码');
  const user = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFoundError('用户');
  const newPhone = normalizePhone(p.data.newPhone);
  const newHash = phoneHash(newPhone, deps.cfg.phoneHmacKey);
  if (newHash === user.phoneHash) throw new HttpError(400, 'VALIDATION', '新手机号与当前手机号相同');
  await verifyOtp(deps.redis, user.phoneHash, p.data.oldCode);
  // 新号码的验证码通过之后才告诉「已注册其他账号」，避免登录用户拿别人的号码试探
  await verifyOtp(deps.redis, newHash, p.data.newCode, { consume: false });
  if (await deps.db.user.findUnique({ where: { phoneHash: newHash }, select: { id: true } })) {
    throw new HttpError(409, 'PHONE_TAKEN', '这个手机号已注册其他账号');
  }
  await consumeOtp(deps.redis, newHash, p.data.newCode);
  await deps.db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { phoneEnc: encryptPhone(newPhone, deps.cfg.phoneEncKey), phoneHash: newHash, phoneMasked: maskPhone(newPhone) },
    });
    await revokeAllForUser(tx, userId);
  });
}

/**
 * 注销账号：本人还是某个租户的所有者时返回 409 OWNS_TENANT（需先转让所有权或注销租户）。
 * 注销后退出全部租户、删除会话、撤销设备令牌；手机号密文和微信绑定清除，手机号可以重新注册。
 */
export async function deleteAccount(db: Db, userId: string): Promise<void> {
  const tenants = await listUserTenants(db, userId);
  const owned = tenants.filter((t) => t.role === 'OWNER');
  if (owned.length > 0) {
    throw new HttpError(409, 'OWNS_TENANT', '你还是以下租户的所有者，请先转让所有权或注销租户', { tenants: owned.map((t) => ({ id: t.id, name: t.name })) });
  }
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM "Membership" WHERE "userId" = ${userId}`;
    await revokeAllDevicesForUser(tx, userId, 'USER_DELETED');
    await revokeAllForUser(tx, userId);
    await tx.user.update({
      where: { id: userId },
      data: { status: 'DELETED', phoneEnc: '', phoneHash: `deleted:${userId}`, phoneMasked: '已注销', wechatUnionId: null, nickname: '已注销用户', lastTenantId: null },
    });
  });
}

export interface NotificationItem {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
  read: boolean;
}

/** 当前租户中发给本人或发给全体成员的通知，最近 100 条 */
export async function listNotifications(db: Db, tenantId: string, userId: string): Promise<{ items: NotificationItem[]; unread: number }> {
  const rows = await db.notification.findMany({
    where: { tenantId, OR: [{ userId }, { userId: null }] },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const items = rows.map((n) => ({ id: n.id, type: n.type, payload: n.payload, createdAt: n.createdAt.toISOString(), read: n.readAt !== null }));
  return { items, unread: items.filter((n) => !n.read).length };
}

export async function markNotificationRead(db: Db, tenantId: string, userId: string, id: string): Promise<void> {
  const r = await db.notification.updateMany({ where: { id, tenantId, OR: [{ userId }, { userId: null }] }, data: { readAt: new Date() } });
  if (r.count === 0) throw notFoundError('通知');
}
