import type { StoreStatus } from '../generated/prisma/enums.js';

/**
 * 店铺状态机（001 data-model §3，T033）：
 * ACTIVE → TRANSFERRED_OUT（被转走）| UNBOUND（解绑保留数据）| PENDING_DELETE（解绑并删除数据）
 * UNBOUND → ACTIVE（同一租户重新绑定）| PENDING_DELETE（解绑后再选择删除）
 * PENDING_DELETE → UNBOUND（30 天内撤销）；到期后设置 purgedAt，状态不再变化
 */
const ALLOWED: Readonly<Record<StoreStatus, readonly StoreStatus[]>> = {
  ACTIVE: ['TRANSFERRED_OUT', 'UNBOUND', 'PENDING_DELETE'],
  UNBOUND: ['ACTIVE', 'PENDING_DELETE'],
  PENDING_DELETE: ['UNBOUND'],
  TRANSFERRED_OUT: [],
};

export class InvalidStoreTransitionError extends Error {
  constructor(from: StoreStatus, to: StoreStatus) {
    super(`店铺状态不能从 ${from} 变为 ${to}`);
    this.name = 'InvalidStoreTransitionError';
  }
}

export function assertStoreTransition(from: StoreStatus, to: StoreStatus): void {
  if (!ALLOWED[from].includes(to)) throw new InvalidStoreTransitionError(from, to);
}

/** 同一家店 7 天内只能转移一次（research R9） */
export const TRANSFER_COOLDOWN_MS = 7 * 24 * 3_600_000;

/** 上次转移后仍在冷却期内时返回剩余秒数，否则返回 0 */
export function cooldownRemainingSec(lastTransferAt: Date | null, now: Date): number {
  if (!lastTransferAt) return 0;
  const left = lastTransferAt.getTime() + TRANSFER_COOLDOWN_MS - now.getTime();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** 待删除期 30 天（FR-017） */
export const DELETE_GRACE_MS = 30 * 24 * 3_600_000;
