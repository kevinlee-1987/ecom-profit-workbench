import { describe, expect, it } from 'vitest';
import { assertStoreTransition, cooldownRemainingSec, InvalidStoreTransitionError, TRANSFER_COOLDOWN_MS } from '../../../src/tenancy/store-state.js';

const S = ['ACTIVE', 'UNBOUND', 'TRANSFERRED_OUT', 'PENDING_DELETE'] as const;
const LEGAL = new Set(['ACTIVE>TRANSFERRED_OUT', 'ACTIVE>UNBOUND', 'ACTIVE>PENDING_DELETE', 'UNBOUND>ACTIVE', 'UNBOUND>PENDING_DELETE', 'PENDING_DELETE>UNBOUND']);

describe('店铺状态机（001 T033）', () => {
  for (const from of S) {
    for (const to of S) {
      const legal = LEGAL.has(`${from}>${to}`);
      it(`${from} → ${to}：${legal ? '允许' : '拒绝'}`, () => {
        if (legal) expect(() => assertStoreTransition(from, to)).not.toThrow();
        else expect(() => assertStoreTransition(from, to)).toThrow(InvalidStoreTransitionError);
      });
    }
  }

  it('冷却期边界：6 天 23 小时仍在冷却期内，7 天整不在', () => {
    const last = new Date('2026-09-01T00:00:00Z');
    expect(cooldownRemainingSec(last, new Date(last.getTime() + 6 * 86_400_000 + 23 * 3_600_000))).toBe(3600);
    expect(cooldownRemainingSec(last, new Date(last.getTime() + TRANSFER_COOLDOWN_MS))).toBe(0);
    expect(cooldownRemainingSec(null, new Date())).toBe(0);
  });
});
