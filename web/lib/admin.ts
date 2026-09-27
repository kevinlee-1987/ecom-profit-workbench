import { DevAdminTokenAuth, type AdminAuth } from '@pdd-profit/server/shared/admin-auth.js';

/** 运营方鉴权（001 落地前为替身，003 T062 替换） */
let auth: AdminAuth | null = null;

export function adminAuth(): AdminAuth {
  auth ??= new DevAdminTokenAuth();
  return auth;
}

/** 仅供测试 */
export function setAdminAuthForTest(a: AdminAuth | null): void {
  auth = a;
}
