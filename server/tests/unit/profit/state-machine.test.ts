import { describe, expect, it } from 'vitest';
import { InvalidTransitionError } from '../../../src/profit/core/errors.js';
import { transition } from '../../../src/profit/core/state-machine.js';
import { PROFIT_STATUSES, type ProfitStatus } from '../../../src/profit/core/types.js';

const LEGAL: Array<[ProfitStatus, ProfitStatus]> = [
  ['ESTIMATED', 'PENDING_SETTLEMENT'],
  ['PENDING_SETTLEMENT', 'ACTUAL'],
  ['ESTIMATED', 'REVERSED'],
  ['PENDING_SETTLEMENT', 'REVERSED'],
  ['ACTUAL', 'REVERSED'],
];

describe('利润状态机（FR-018）', () => {
  for (const from of PROFIT_STATUSES) {
    for (const to of PROFIT_STATUSES) {
      const legal = LEGAL.some(([f, t]) => f === from && t === to);
      it(`${from} → ${to} ${legal ? '允许' : '拒绝'}`, () => {
        if (legal) expect(() => transition(from, to)).not.toThrow();
        else expect(() => transition(from, to)).toThrow(InvalidTransitionError);
      });
    }
  }

  it('错误信息可读', () => {
    expect(() => transition('ESTIMATED', 'ACTUAL')).toThrow('不允许 ESTIMATED（预估）直接变为 ACTUAL（实际）');
  });
});
