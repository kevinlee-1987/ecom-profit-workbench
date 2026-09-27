import type { Db, Tx } from './db.js';
import type { PermissionChecker } from './permission.js';
import type { TenantScope } from './tenant/scope.js';

/**
 * 角色与权限矩阵（001 contracts/permissions.md，research R8，T012）。新增 action 时必须同时修改契约文档、这张表和测试。
 */
export const ROLES = ['OWNER', 'ADMIN', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

const ALL: readonly Role[] = ['OWNER', 'ADMIN', 'VIEWER'];
const MANAGERS: readonly Role[] = ['OWNER', 'ADMIN'];
const OWNER_ONLY: readonly Role[] = ['OWNER'];

export const PERMISSIONS = {
  'dashboard.read': ALL,
  'cost.write': MANAGERS,
  'sellerFee.write': MANAGERS,
  'feeRule.write': MANAGERS,
  'rebuild.request': MANAGERS,
  'store.bind': MANAGERS,
  'store.transfer': MANAGERS,
  'store.unbind': MANAGERS,
  'store.syncSelection': OWNER_ONLY,
  'ingest.upload': MANAGERS,
  'member.invite': MANAGERS,
  'member.remove': MANAGERS,
  'member.roleChange': OWNER_ONLY,
  'owner.transfer': OWNER_ONLY,
  'tenant.rename': MANAGERS,
  'tenant.delete': OWNER_ONLY,
  'device.revokeOthers': MANAGERS,
  'aiDiagnosis.run': ALL,
  'aiDiagnosis.read': ALL,
  'push.configure': MANAGERS,
  'push.read': ALL,
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof PERMISSIONS;
export const ACTIONS = Object.keys(PERMISSIONS) as Action[];

export function roleCan(role: Role, action: Action): boolean {
  return (PERMISSIONS[action] as readonly Role[]).includes(role);
}

/** 按成员关系判断（正式实现，替换 004 的 AllowAllPermissionChecker）；不是成员一律拒绝 */
export class MembershipPermissionChecker implements PermissionChecker {
  constructor(private readonly db: Db | Tx) {}

  async roleOf(scope: TenantScope, userId: string): Promise<Role | null> {
    const m = await this.db.membership.findFirst({ where: { tenantId: scope.tenantId, userId }, select: { role: true } });
    return m?.role ?? null;
  }

  async can(scope: TenantScope, userId: string, action: Action): Promise<boolean> {
    const role = await this.roleOf(scope, userId);
    return role !== null && roleCan(role, action);
  }

  /** 004 的 canManageCosts 映射为 cost.write */
  canManageCosts(scope: TenantScope, userId: string): Promise<boolean> {
    return this.can(scope, userId, 'cost.write');
  }
}
