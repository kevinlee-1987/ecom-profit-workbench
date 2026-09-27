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

/**
 * 把一次重算得到的状态变化展开成需要写事件的每一步（data-model E、不变量 7）：
 * 账单先于确认收货到达时，预估 → 实际要依次经过待结算，写两条事件。
 * 状态不变时返回空数组。
 */
export function expandPath(from: ProfitStatus, to: ProfitStatus): ProfitStatus[] {
  if (from === to) return [];
  if (from === 'ESTIMATED' && to === 'ACTUAL') return ['PENDING_SETTLEMENT', 'ACTUAL'];
  return [to];
}
