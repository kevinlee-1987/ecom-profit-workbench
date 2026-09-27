import { registerStub } from '@pdd-profit/server/shared/stubs.js';
import { tenantScope, type TenantScope } from '@pdd-profit/server/shared/tenant/scope.js';

/**
 * 会话 / 设备令牌解析（001 contracts/stub-replacements.md 中的 SessionResolver、DeviceTokenResolver）。
 * tenantId 只能来自这里，不接受请求参数或插件上报的租户信息（宪章原则 II）。
 *
 * 001 实现前的替身：接受 `Authorization: Bearer dev:<tenantId>:<userId>`，只在非生产环境生效；
 * 生产环境启动时 assertNoStubsInProduction() 会因为这个替身直接报错（003 T062 替换）。
 */
export interface RequestIdentity {
  scope: TenantScope;
  userId: string;
}

registerStub('DevSessionResolver');

export function resolveIdentity(request: Request): RequestIdentity | null {
  if (process.env.NODE_ENV === 'production') return null;
  const m = /^Bearer dev:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(request.headers.get('authorization') ?? '');
  if (!m?.[1] || !m[2]) return null;
  return { scope: tenantScope(m[1]), userId: m[2] };
}
