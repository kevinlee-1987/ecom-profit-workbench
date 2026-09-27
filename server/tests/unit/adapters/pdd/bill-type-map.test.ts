import { describe, expect, it } from 'vitest';
import { mapBillType } from '../../../../src/adapters/pdd/bill-type-map.js';

describe('拼多多账单类型映射（research R9，M0 校准）', () => {
  it('已知类型正确映射', () => {
    expect(mapBillType('交易收入')).toEqual({ feeKind: 'INCOME', unmapped: false });
    expect(mapBillType('技术服务费')).toEqual({ feeKind: 'TECH_SERVICE', unmapped: false });
    expect(mapBillType('运费险')).toEqual({ feeKind: 'SHIPPING_INSURANCE', unmapped: false });
  });

  it('前后空白不影响映射', () => {
    expect(mapBillType('  技术服务费 ')).toEqual({ feeKind: 'TECH_SERVICE', unmapped: false });
  });

  it('未知类型映射为 OTHER 并返回告警标记（宪章原则 IV）', () => {
    expect(mapBillType('某种新费用')).toEqual({ feeKind: 'OTHER', unmapped: true });
  });
});
