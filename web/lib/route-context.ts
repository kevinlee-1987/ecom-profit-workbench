import { loadAuthConfig } from '@pdd-profit/server/auth/config.js';
import { resolveRequestUser, type RequestAuthDeps } from '@pdd-profit/server/auth/request-auth.js';
import type { UserContext } from '@pdd-profit/server/auth/session-resolver.js';
import { assertSameOrigin } from '@pdd-profit/server/auth/session.js';
import { roleCan, type Action } from '@pdd-profit/server/shared/permissions.js';
import { ingestDeps } from './deps.js';
import { errorResponse, toResponse } from './http.js';

/**
 * 所有 Route Handler 都必须经过 withUser 或 withOperator（001 T014、T061）：
 * - 每次请求都解析身份（会话 / 设备令牌），不缓存
 * - 网页会话发起的写请求校验来源（防 CSRF）
 * - 按权限矩阵校验 action；null 表示只要求登录并选中租户
 */
export type { UserContext };

/** 标记在包装后的函数上，供 T061 的覆盖测试检查 */
export const ROUTE_GUARD = Symbol.for('pdd-profit.route-guard');
export interface RouteGuardInfo {
  kind: 'user' | 'operator';
  action: Action | null;
}

let deps: RequestAuthDeps | null = null;
export function requestAuthDeps(): RequestAuthDeps {
  deps ??= { db: ingestDeps().db, devAuth: process.env.DEV_AUTH === '1' };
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
