import type { Session } from '../generated/prisma/client.js';
import type { Db, Tx } from '../shared/db.js';
import { HttpError } from '../shared/http-error.js';
import { generateToken, hashToken } from './tokens.js';

/**
 * 用户会话（001 research R1，T009）：Cookie `sid` 中是随机令牌，数据库只存哈希。
 * 7 天不活动就过期；为减少写库，最多每 10 分钟更新一次 lastSeenAt（同时顺延过期时间）。
 */
export const SESSION_TTL_MS = 7 * 24 * 3600_000;
export const TOUCH_INTERVAL_MS = 10 * 60_000;
export const SESSION_COOKIE = 'sid';
export const OPERATOR_COOKIE = 'op_sid';

type DbLike = Db | Tx;

export async function createSession(
  db: DbLike,
  s: { userId: string; activeTenantId: string | null; userAgent?: string | null; ip?: string | null },
  now: Date = new Date(),
): Promise<{ token: string; session: Session }> {
  const token = generateToken();
  const session = await db.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: s.userId,
      activeTenantId: s.activeTenantId,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      userAgent: s.userAgent?.slice(0, 300) ?? null,
      ip: s.ip?.slice(0, 64) ?? null,
    },
  });
  return { token, session };
}

/** 有效的会话；已过期的顺手删除。距离上次更新超过 10 分钟时顺延 */
export async function validateSession(db: DbLike, token: string, now: Date = new Date()): Promise<Session | null> {
  if (!token) return null;
  const s = await db.session.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!s) return null;
  if (s.expiresAt.getTime() <= now.getTime()) {
    await db.session.deleteMany({ where: { id: s.id } });
    return null;
  }
  if (now.getTime() - s.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
    const updated = { lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) };
    await db.session.updateMany({ where: { id: s.id }, data: updated });
    return { ...s, ...updated };
  }
  return s;
}

export async function revokeSession(db: DbLike, token: string): Promise<void> {
  await db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}

export async function revokeAllForUser(db: DbLike, userId: string): Promise<number> {
  return (await db.session.deleteMany({ where: { userId } })).count;
}

export async function setActiveTenant(db: DbLike, sessionId: string, tenantId: string | null): Promise<void> {
  await db.session.updateMany({ where: { id: sessionId }, data: { activeTenantId: tenantId } });
}

/** Set-Cookie 值：httpOnly; Secure; SameSite=Lax（开发环境的 http://localhost 不加 Secure） */
export function sessionCookie(name: string, token: string, secure: boolean, maxAgeSec = SESSION_TTL_MS / 1000): string {
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeSec)}${secure ? '; Secure' : ''}`;
}

export function clearCookie(name: string, secure: boolean): string {
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function readCookie(cookieHeader: string | null, name: string): string | null {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(cookieHeader ?? '');
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 写请求的来源校验（防 CSRF）：Origin（没有时看 Referer）必须是本站。
 * 插件用设备令牌（Authorization: Bearer）发起的请求不带 Cookie，不受 CSRF 影响，由调用方决定是否跳过。
 */
export function assertSameOrigin(request: { method: string; headers: { get(name: string): string | null } }, allowedOrigins: readonly string[]): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return;
  const origin = request.headers.get('origin');
  let source = origin;
  if (!source) {
    const referer = request.headers.get('referer');
    try {
      source = referer ? new URL(referer).origin : null;
    } catch {
      source = null;
    }
  }
  if (!source || !allowedOrigins.includes(source)) throw new HttpError(403, 'CSRF', '请求来源不被允许');
}
