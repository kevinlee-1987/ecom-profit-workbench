import { DevAdminTokenAuth, type AdminAuth } from '@pdd-profit/server/shared/admin-auth.js';

/**
 * 运营方的开发令牌（`Bearer admin:<ADMIN_TOKEN>`）：只在非生产环境且设置了 ADMIN_TOKEN 时启用，用于测试和本地调试。
 * 正式身份是运营方会话 + TOTP（withOperator 中的 resolveOperator，001 T052）；生产环境不会创建这个替身（001 T058）。
 */
const NO_DEV_TOKEN: AdminAuth = { resolveOperator: () => null };
let auth: AdminAuth | null = null;

export function adminAuth(): AdminAuth {
  auth ??= process.env.NODE_ENV !== 'production' && process.env.ADMIN_TOKEN ? new DevAdminTokenAuth() : NO_DEV_TOKEN;
  return auth;
}

/** 仅供测试 */
export function setAdminAuthForTest(a: AdminAuth | null): void {
  auth = a;
}
