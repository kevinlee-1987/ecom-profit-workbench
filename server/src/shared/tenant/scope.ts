/**
 * 租户范围（宪章原则 II）：所有 repo 函数的第一个参数。
 * tenantId 只能来自服务端会话、设备令牌或服务端写入的任务 payload，不能取自请求参数或插件上报内容。
 */
export interface TenantScope {
  readonly tenantId: string;
}

export function tenantScope(tenantId: string): TenantScope {
  if (!tenantId) throw new Error('tenantId 不能为空');
  return Object.freeze({ tenantId });
}
