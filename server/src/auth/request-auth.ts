import type { Db } from '../shared/db.js';
import { registerStub } from '../shared/stubs.js';
import { tenantScope } from '../shared/tenant/scope.js';
import { OPERATOR_COOKIE, readCookie, SESSION_COOKIE } from './session.js';
import { resolveSessionUser, unauthorized, type UserContext } from './session-resolver.js';

/** 插件设备令牌的解析（US5 实现）；没有配置时 Bearer 令牌一律 401 */
export type DeviceTokenResolver = (token: string) => Promise<UserContext>;

export interface RequestAuthDeps {
  db: Db;
  deviceTokens?: DeviceTokenResolver;
  /**
   * 开发替身（001 之前的 `Bearer dev:<tenantId>:<userId>` 和 cookie `dev_session`）：只在测试和本地开发中显式打开，
   * 生产环境一律关闭；打开时登记为替身，生产环境启动检查会报错。
   */
  devAuth?: boolean;
}

const DEV_ID = /^([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;

/**
 * 业务接口的身份解析（001 research R2、R12）：
 * - 带运营方会话 `op_sid` → 401（业务接口不接受运营方身份，FR-027）
 * - `Authorization: Bearer <设备令牌>` → 插件
 * - Cookie `sid` → 网页会话
 */
export async function resolveRequestUser(deps: RequestAuthDeps, headers: { authorization: string | null; cookie: string | null }): Promise<UserContext> {
  if (readCookie(headers.cookie, OPERATOR_COOKIE) && !readCookie(headers.cookie, SESSION_COOKIE)) {
    throw unauthorized('OPERATOR_SESSION_NOT_ALLOWED', '运营方账号不能访问业务接口');
  }
  const devAuth = deps.devAuth === true && process.env.NODE_ENV !== 'production';
  if (devAuth) registerStub('DevAuth');
  const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
  if (bearer) {
    const dev = devAuth ? DEV_ID.exec(bearer.replace(/^dev:/, '')) : null;
    if (dev && bearer.startsWith('dev:')) return { scope: tenantScope(dev[1] as string), userId: dev[2] as string, role: 'OWNER', via: 'dev' };
    if (!deps.deviceTokens) throw unauthorized('DEVICE_TOKEN_INVALID', '插件令牌无效，请重新连接');
    return deps.deviceTokens(bearer);
  }
  const sid = readCookie(headers.cookie, SESSION_COOKIE);
  if (sid) return resolveSessionUser(deps.db, sid);
  if (devAuth) {
    const dev = DEV_ID.exec(readCookie(headers.cookie, 'dev_session') ?? '');
    if (dev) return { scope: tenantScope(dev[1] as string), userId: dev[2] as string, role: 'OWNER', via: 'dev' };
  }
  throw unauthorized();
}
