import { registerStub } from './stubs.js';
import type { TenantScope } from './tenant/scope.js';

/**
 * 权限判断（004 research R10，001 contracts/stub-replacements.md 中的 PermissionChecker）。
 * 正式实现由 001 按角色矩阵提供（004 T045 替换）。
 */
export interface PermissionChecker {
  canManageCosts(scope: TenantScope, userId: string): Promise<boolean>;
}

/** 001 之前的替身：全部放行；生产环境启动时会因为这个替身拒绝启动 */
export class AllowAllPermissionChecker implements PermissionChecker {
  constructor() {
    registerStub('AllowAllPermissionChecker');
  }
  async canManageCosts(): Promise<boolean> {
    return true;
  }
}

/** 测试用：全部拒绝（004 T043） */
export class DenyAllPermissionChecker implements PermissionChecker {
  async canManageCosts(): Promise<boolean> {
    return false;
  }
}
