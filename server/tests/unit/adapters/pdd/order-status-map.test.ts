import { describe, expect, it } from 'vitest';
import { mapOrderStatus, resolveReceivedAt } from '../../../../src/adapters/pdd/order-status-map.js';

describe('订单状态映射（占位，【M0 校准】）', () => {
  it('已知状态映射到阶段，未知状态标记 unrecognized', () => {
    expect(mapOrderStatus(' 已发货 ')).toEqual({ stage: 'SHIPPED', unrecognized: false });
    expect(mapOrderStatus('某种新状态')).toEqual({ stage: null, unrecognized: true });
  });

  it('收货时间：有列用列；没有列时已收货状态取状态更新时间；否则为空', () => {
    const col = new Date('2026-09-20T00:00:00Z');
    const upd = new Date('2026-09-21T00:00:00Z');
    expect(resolveReceivedAt(col, 'SHIPPED', upd)).toEqual({ receivedAt: col, receivedAtSource: 'COLUMN' });
    expect(resolveReceivedAt(null, 'RECEIVED', upd)).toEqual({ receivedAt: upd, receivedAtSource: 'STATUS' });
    expect(resolveReceivedAt(null, 'SHIPPED', upd)).toEqual({ receivedAt: null, receivedAtSource: null });
    expect(resolveReceivedAt(null, 'RECEIVED', null)).toEqual({ receivedAt: null, receivedAtSource: null });
  });
});
