import { describe, expect, it } from 'vitest';
import { ProfitInputError } from '../../../src/profit/core/errors.js';
import {
  parseBillFlow,
  parseCostRecord,
  parseFeeRule,
  parseOrder,
  parsePromoDaily,
  parseSellerFeeRow,
} from '../../../src/profit/core/schemas.js';
import { billFlow, cost, feeRule, order, promo, sellerFeeRow } from '../../fixtures/profit/builders.js';

function expectInputError(fn: () => unknown, entity: string, field: string, recordId: string): ProfitInputError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProfitInputError);
    const err = e as ProfitInputError;
    expect(err.entity).toBe(entity);
    expect(err.field).toBe(field);
    expect(err.recordId).toBe(recordId);
    return err;
  }
  throw new Error('没有抛出 ProfitInputError');
}

const without = <T extends object>(obj: T, key: keyof T): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
  delete copy[key as string];
  return copy;
};

describe('输入校验：缺少必填字段时抛出可读错误', () => {
  it('订单缺 sellerIncome', () => {
    const o = order({ orderNo: 'A-1001' });
    const err = expectInputError(
      () => parseOrder({ ...without(o, 'sellerIncome'), sellerIncome: undefined }),
      '订单',
      'sellerIncome',
      'A-1001',
    );
    expect(err.message).toBe('订单 A-1001 缺少字段 sellerIncome');
  });

  it('订单 quantity < 1', () => {
    const o = order({ orderNo: 'A-1002' });
    const err = expectInputError(
      () => parseOrder({ ...o, sellerIncome: '50.00', quantity: 0 }),
      '订单',
      'quantity',
      'A-1002',
    );
    expect(err.message).toContain('quantity 必须 ≥ 1');
  });

  it('账单流水缺 amount', () => {
    const b = billFlow({ flowNo: 'F-1' });
    expectInputError(() => parseBillFlow({ ...without(b, 'amount') }), '账单流水', 'amount', 'F-1');
  });

  it('推广日数据缺 spend', () => {
    const p = promo();
    expectInputError(
      () => parsePromoDaily({ ...without(p, 'spend'), gmv: '1' }),
      '推广日数据',
      'spend',
      'plan-1:p1:2026-09-15',
    );
  });

  it('成本记录 unitCost 为负数', () => {
    const c = cost({ id: 'c-9' });
    expectInputError(() => parseCostRecord({ ...c, unitCost: '-1', effectiveFrom: c.effectiveFrom }), '成本记录', 'unitCost', 'c-9');
  });

  it('SKU_ID 类型的成本必须有 storeId', () => {
    expectInputError(
      () => parseCostRecord({ id: 'c-10', tenantId: 't1', keyType: 'SKU_ID', keyValue: 'k1', unitCost: '1', effectiveFrom: '2026-09-01' }),
      '成本记录',
      'storeId',
      'c-10',
    );
  });

  it('费率规则 value 为负数', () => {
    const r = feeRule({ id: 'r-1' });
    expectInputError(() => parseFeeRule({ ...r, value: '-0.1', effectiveFrom: r.effectiveFrom }), '费率规则', 'value', 'r-1');
  });

  it('店铺默认的卖家费用配置缺 waybillPerOrder', () => {
    const s = sellerFeeRow({ id: 'sf-x' });
    expectInputError(
      () => parseSellerFeeRow({ ...without(s, 'waybillPerOrder'), packagingPerUnit: '0.8', returnRecoveryRatio: '1' }),
      '卖家费用配置',
      'waybillPerOrder',
      'sf-x',
    );
  });

  it('returnRecoveryRatio 超出 [0,1]', () => {
    expectInputError(
      () =>
        parseSellerFeeRow({
          id: 'sf-y',
          storeId: 's1',
          productId: 'p1',
          returnRecoveryRatio: '1.2',
          effectiveFrom: '2026-01-01',
        }),
      '卖家费用配置',
      'returnRecoveryRatio',
      'sf-y',
    );
  });

  it('金额从字符串精确解析为 Decimal', () => {
    const o = order({ sellerIncome: '0.10' });
    expect(o.sellerIncome.plus('0.20').toFixed(2)).toBe('0.30');
  });
});
