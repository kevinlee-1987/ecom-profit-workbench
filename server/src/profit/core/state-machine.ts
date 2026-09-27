import { InvalidTransitionError } from './errors.js';
import type { ProfitStatus } from './types.js';

const NAMES: Record<ProfitStatus, string> = {
  ESTIMATED: '预估',
  PENDING_SETTLEMENT: '待结算',
  ACTUAL: '实际',
  REVERSED: '冲回',
};

const ALLOWED: ReadonlySet<string> = new Set([
  'ESTIMATED>PENDING_SETTLEMENT',
  'PENDING_SETTLEMENT>ACTUAL',
  'ESTIMATED>REVERSED',
  'PENDING_SETTLEMENT>REVERSED',
  'ACTUAL>REVERSED',
]);

/**
 * 校验利润状态迁移（data-model E，FR-018）。只允许：
 * 预估 → 待结算 → 实际，以及预估 / 待结算 / 实际 → 冲回。
 * 由输入变化引起的状态回退（如退款撤销）由 computeOrder 直接推导，不经过这里。
 */
export function transition(from: ProfitStatus, to: ProfitStatus): void {
  if (!ALLOWED.has(`${from}>${to}`)) {
    throw new InvalidTransitionError(`不允许 ${from}（${NAMES[from]}）直接变为 ${to}（${NAMES[to]}）`);
  }
}
