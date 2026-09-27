import { describe, expect, it } from 'vitest';
import { mapRefundType } from '../../../../src/adapters/pdd/refund-type-map.js';
import { REFUND_TYPES } from '../../../../src/profit/core/types.js';

describe('拼多多退款状态映射（research R10，M0 校准）', () => {
  it('已完成的退款映射到 RefundType 枚举', () => {
    expect(mapRefundType('发货前退款')).toEqual({ refundType: 'BEFORE_SHIP', unrecognized: false });
    expect(mapRefundType('仅退款')).toEqual({ refundType: 'REFUND_ONLY', unrecognized: false });
    expect(mapRefundType('退货退款')).toEqual({ refundType: 'RETURN_REFUND', unrecognized: false });
    expect(mapRefundType('部分退款')).toEqual({ refundType: 'PARTIAL', unrecognized: false });
  });

  it('输出一定属于 RefundType 枚举或为 null', () => {
    for (const raw of ['发货前退款', '仅退款', '退货退款', '部分退款', '某种新状态']) {
      const { refundType } = mapRefundType(raw);
      expect(refundType === null || (REFUND_TYPES as readonly string[]).includes(refundType)).toBe(true);
    }
  });

  it('申请中、已关闭、已撤销的退款不算已完成，refundType 为空', () => {
    for (const raw of ['退款中', '售后处理中', '退款关闭', '已撤销']) {
      expect(mapRefundType(raw)).toEqual({ refundType: null, unrecognized: false });
    }
  });

  it('未知退款状态按仅退款处理（最保守），并带 unrecognized 标记', () => {
    expect(mapRefundType('某种新状态')).toEqual({ refundType: 'REFUND_ONLY', unrecognized: true });
  });

  it('空值表示没有退款', () => {
    expect(mapRefundType('')).toEqual({ refundType: null, unrecognized: false });
    expect(mapRefundType(null)).toEqual({ refundType: null, unrecognized: false });
  });
});
