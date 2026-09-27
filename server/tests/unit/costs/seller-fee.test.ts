import { describe, expect, it } from 'vitest';
import { nextFeeRow, type FeeValues } from '../../../src/costs/core/seller-fee.js';
import { D } from '../../../src/shared/decimal.js';

const prev: FeeValues = { waybillPerOrder: D('2.8'), packagingPerUnit: D('0.5'), returnRecoveryRatio: D('0.8') };

describe('卖家费用配置的新行（004 T036）', () => {
  it('没改的字段从上一行复制；只改可回收比例时 changed 只有它', () => {
    const r = nextFeeRow(prev, { returnRecoveryRatio: D('0.6') }, true);
    expect(r.values.waybillPerOrder?.toString()).toBe('2.8');
    expect(r.values.returnRecoveryRatio?.toString()).toBe('0.6');
    expect(r.changed).toEqual(['returnRecoveryRatio']);
    expect(r.missing).toEqual([]);
  });

  it('值相同（精度不同）不算修改', () => {
    expect(nextFeeRow(prev, { waybillPerOrder: D('2.8000') }, true).changed).toEqual([]);
  });

  it('店铺默认行第一次设置：三个字段都要有值，缺哪个报哪个', () => {
    expect(nextFeeRow(null, { waybillPerOrder: D('3') }, true).missing).toEqual(['packagingPerUnit', 'returnRecoveryRatio']);
    const ok = nextFeeRow(null, { waybillPerOrder: D('3'), packagingPerUnit: D('0'), returnRecoveryRatio: D('1') }, true);
    expect(ok.missing).toEqual([]);
    expect(ok.changed).toEqual(['waybillPerOrder', 'packagingPerUnit', 'returnRecoveryRatio']);
  });

  it('商品覆盖行：允许字段为空；显式传 null 表示清空（回退到店铺默认）', () => {
    const first = nextFeeRow(null, { waybillPerOrder: D('6') }, false);
    expect(first.missing).toEqual([]);
    expect(first.values).toEqual({ waybillPerOrder: D('6'), packagingPerUnit: null, returnRecoveryRatio: null });
    expect(first.changed).toEqual(['waybillPerOrder']);
    const cleared = nextFeeRow(first.values, { waybillPerOrder: null, packagingPerUnit: D('1') }, false);
    expect(cleared.values.waybillPerOrder).toBeNull();
    expect(cleared.changed).toEqual(['waybillPerOrder', 'packagingPerUnit']);
  });
});
