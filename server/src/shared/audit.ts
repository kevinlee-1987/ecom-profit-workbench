import type { Prisma } from '../generated/prisma/client.js';
import { containsPhone } from '../auth/phone-crypto.js';
import type { Db, Tx } from './db.js';

/**
 * 统一审计日志（001 research R13，T007）：必须在调用方的事务中写入，只追加。
 * before / after / reason 中出现手机号明文时直接抛错（data-model §6：只能用脱敏手机号）。
 */
export type AuditAction =
  | 'store.bind'
  | 'store.transfer'
  | 'store.unbind'
  | 'store.delete_request'
  | 'store.delete_cancel'
  | 'store.purged'
  | 'member.invite'
  | 'member.remove'
  | 'member.role_change'
  | 'owner.transfer'
  | 'plan.set'
  | 'login_link.issue'
  | 'operator.reparse'
  | 'user.disable'
  | 'user.enable'
  | 'tenant.create'
  | 'tenant.delete_request'
  | 'tenant.delete_cancel'
  | 'tenant.purged'
  // 008 运营后台的平台配置（tenantId 为空）
  | 'platform.llm.update'
  | 'platform.llm.test'
  | 'platform.plan.update';

export interface AuditEntry {
  tenantId?: string | null;
  actorType: 'USER' | 'OPERATOR' | 'SYSTEM';
  actorId: string;
  action: AuditAction;
  targetType: string;
  targetId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  reason?: string;
}

export class AuditPhoneLeakError extends Error {
  constructor(action: string) {
    super(`审计日志 ${action} 中出现了手机号明文`);
    this.name = 'AuditPhoneLeakError';
  }
}

export async function writeAudit(tx: Tx | Db, e: AuditEntry): Promise<void> {
  const text = JSON.stringify([e.before ?? null, e.after ?? null, e.reason ?? null]);
  if (containsPhone(text)) throw new AuditPhoneLeakError(e.action);
  await tx.auditLog.create({
    data: {
      tenantId: e.tenantId ?? null,
      actorType: e.actorType,
      actorId: e.actorId,
      action: e.action,
      targetType: e.targetType,
      targetId: e.targetId,
      ...(e.before !== undefined ? { before: e.before } : {}),
      ...(e.after !== undefined ? { after: e.after } : {}),
      ...(e.reason !== undefined ? { reason: e.reason } : {}),
    },
  });
}
