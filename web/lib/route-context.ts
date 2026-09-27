import { loadAuthConfig } from '@pdd-profit/server/auth/config.js';
import { resolveDeviceToken } from '@pdd-profit/server/auth/device-token.js';
import { resolveRequestUser, type RequestAuthDeps } from '@pdd-profit/server/auth/request-auth.js';
import { resolveSession, type SessionIdentity, type UserContext } from '@pdd-profit/server/auth/session-resolver.js';
import { resolveOperator } from '@pdd-profit/server/auth/operator-auth.js';
import { assertSameOrigin, OPERATOR_COOKIE, readCookie, SESSION_COOKIE } from '@pdd-profit/server/auth/session.js';
import { roleCan, type Action } from '@pdd-profit/server/shared/permissions.js';
import { adminAuth } from './admin.js';
import { ingestDeps } from './deps.js';
import { errorResponse, toResponse } from './http.js';

/**
 * 所有 Route Handler 都必须经过 withUser 或 withOperator（001 T014、T061）：
 * - 每次请求都解析身份（会话 / 设备令牌），不缓存
 * - 网页会话发起的写请求校验来源（防 CSRF）
 * - 按权限矩阵校验 action；null 表示只要求登录并选中租户
 */
export type { SessionIdentity, UserContext };

/** 标记在包装后的函数上，供 T061 的覆盖测试检查 */
export const ROUTE_GUARD = Symbol.for('pdd-profit.route-guard');
export interface RouteGuardInfo {
  /** user：业务接口；session：已登录即可（不要求选中租户）；public：明确不需要登录（登录接口本身）；operator：运营方 */
  kind: 'user' | 'session' | 'operator' | 'public';
  action: Action | null;
}

let deps: RequestAuthDeps | null = null;
export function requestAuthDeps(): RequestAuthDeps {
  if (!deps) {
    const db = ingestDeps().db;
    deps = { db, devAuth: process.env.DEV_AUTH === '1', deviceTokens: (token) => resolveDeviceToken(db, token) };
  }
  return deps;
}
/** 仅供测试和组装：替换身份解析依赖（例如接入设备令牌解析） */
export function setRequestAuthDeps(d: RequestAuthDeps | null): void {
  deps = d;
}

function allowedOrigins(request: Request): string[] {
  return [loadAuthConfig().publicOrigin, new URL(request.url).origin];
}

export function withUser<C = unknown>(action: Action | null, handler: (request: Request, who: UserContext, ctx: C) => Promise<Response>) {
  const wrapped = async (request: Request, ctx: C = undefined as C): Promise<Response> => {
    try {
      const who = await resolveRequestUser(requestAuthDeps(), { authorization: request.headers.get('authorization'), cookie: request.headers.get('cookie') });
      if (who.via === 'session') assertSameOrigin(request, allowedOrigins(request));
      if (action && !roleCan(who.role, action)) return errorResponse(403, 'FORBIDDEN_ROLE', '当前角色没有这个操作的权限');
      return await handler(request, who, ctx);
    } catch (e) {
      return toResponse(e);
    }
  };
  const info: RouteGuardInfo = { kind: 'user', action };
  return Object.assign(wrapped, { [ROUTE_GUARD]: info });
}

/** 已登录即可（切换租户、新建租户、退出、我的资料）：只接受网页会话 */
export function withSession<C = unknown>(handler: (request: Request, s: SessionIdentity & { token: string }, ctx: C) => Promise<Response>) {
  const wrapped = async (request: Request, ctx: C = undefined as C): Promise<Response> => {
    try {
      const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE);
      const s = await resolveSession(requestAuthDeps().db, token);
      assertSameOrigin(request, allowedOrigins(request));
      return await handler(request, { ...s, token: token ?? '' }, ctx);
    } catch (e) {
      return toResponse(e);
    }
  };
  const info: RouteGuardInfo = { kind: 'session', action: null };
  return Object.assign(wrapped, { [ROUTE_GUARD]: info });
}

/** 明确不需要登录的接口（发送验证码、验证码登录）：写请求同样校验来源 */
export function withPublic<C = unknown>(handler: (request: Request, ctx: C) => Promise<Response>) {
  const wrapped = async (request: Request, ctx: C = undefined as C): Promise<Response> => {
    try {
      assertSameOrigin(request, allowedOrigins(request));
      return await handler(request, ctx);
    } catch (e) {
      return toResponse(e);
    }
  };
  const info: RouteGuardInfo = { kind: 'public', action: null };
  return Object.assign(wrapped, { [ROUTE_GUARD]: info });
}

/**
 * 客户端 IP（用于验证码按 IP 限频、会话记录）。X-Forwarded-For 的前面几段是客户端自己可以随便写的，
 * 只有最后一段是我们自己的 nginx（proxy_add_x_forwarded_for）追加的真实来源地址，所以取最后一段（docs/deploy.md）。
 */
export function clientIp(request: Request): string {
  const hops = request.headers.get('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
  return hops.at(-1) || request.headers.get('x-real-ip') || 'unknown';
}

/**
 * 运营后台接口（001 research R12）：只认运营方会话 op_sid（且已通过 TOTP）。
 * 非生产环境设置了 ADMIN_TOKEN 时，另外接受 003 时期的开发替身 `Authorization: Bearer admin:<ADMIN_TOKEN>`。
 */
export function withOperator<C = unknown>(handler: (request: Request, operatorId: string, ctx: C) => Promise<Response>) {
  const wrapped = async (request: Request, ctx: C = undefined as C): Promise<Response> => {
    try {
      const dev = adminAuth().resolveOperator(request.headers.get('authorization'));
      let operatorId: string;
      if (dev) operatorId = dev;
      else {
        operatorId = await resolveOperator(requestAuthDeps().db, readCookie(request.headers.get('cookie'), OPERATOR_COOKIE));
        assertSameOrigin(request, allowedOrigins(request));
      }
      return await handler(request, operatorId, ctx);
    } catch (e) {
      return toResponse(e);
    }
  };
  const info: RouteGuardInfo = { kind: 'operator', action: null };
  return Object.assign(wrapped, { [ROUTE_GUARD]: info });
}
