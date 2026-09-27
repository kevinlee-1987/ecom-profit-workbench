import {
  parseBillFlow,
  parseCostRecord,
  parseFeeRule,
  parseOrder,
  parsePromoDaily,
  parseSellerFeeRow,
  type BillFlowInput,
  type CostRecordInput,
  type FeeRuleInput,
  type OrderInput,
  type PromoDailyInput,
  type SellerFeeInput,
  type SellerFeeRow,
} from '../../../src/profit/core/schemas.js';

/**
 * 测试数据构造器：带合理默认值，金额一律用字符串，经过和生产相同的 zod 校验。
 * 默认租户 t1、店铺 s1、商品 p1 / SKU k1 / 商家编码 MC-1。
 */

let seq = 0;
const next = (prefix: string): string => `${prefix}${++seq}`;

export type Raw<T> = { [K in keyof T]?: unknown };

export function order(o: Raw<OrderInput> = {}): OrderInput {
  const orderNo = (o.orderNo as string | undefined) ?? next('ORD-');
  return parseOrder({
    id: orderNo,
    tenantId: 't1',
    storeId: 's1',
    platform: 'PDD',
    orderNo,
    orderedAt: '2026-09-15T02:00:00Z',
    paidAt: '2026-09-15T02:01:00Z',
    shippedAt: null,
    receivedAt: null,
    productId: 'p1',
    skuId: 'k1',
    merchantCode: 'MC-1',
    categoryId: null,
    quantity: 1,
    sellerIncome: '50.00',
    province: '浙江省',
    refundType: null,
    refundAmount: null,
    refundedAt: null,
    goodsReturned: null,
    ...o,
  });
}

export function cost(c: Raw<CostRecordInput> = {}): CostRecordInput {
  return parseCostRecord({
    id: next('cost-'),
    tenantId: 't1',
    storeId: null,
    keyType: 'MERCHANT_CODE',
    keyValue: 'MC-1',
    unitCost: '20.00',
    effectiveFrom: '2026-09-01T00:00:00Z',
    ...c,
  });
}

export function feeRule(r: Raw<FeeRuleInput> = {}): FeeRuleInput {
  return parseFeeRule({
    id: next('rule-'),
    origin: 'OVERRIDE',
    platform: 'PDD',
    storeId: null,
    categoryId: null,
    feeKind: 'TECH_SERVICE',
    method: 'RATE_OF_INCOME',
    value: '0.006',
    effectiveFrom: '2026-01-01T00:00:00Z',
    ...r,
  });
}

export function sellerFeeRow(r: Raw<SellerFeeRow> = {}): SellerFeeRow {
  return parseSellerFeeRow({
    id: next('sf-'),
    storeId: 's1',
    productId: null,
    waybillPerOrder: '2.50',
    packagingPerUnit: '0.80',
    returnRecoveryRatio: '1',
    effectiveFrom: '2026-01-01T00:00:00Z',
    ...r,
  });
}

export function sellerFee(...rows: SellerFeeRow[]): SellerFeeInput {
  return { rows: rows.length ? rows : [sellerFeeRow()] };
}

export function promo(p: Raw<PromoDailyInput> = {}): PromoDailyInput {
  return parsePromoDaily({
    tenantId: 't1',
    storeId: 's1',
    planId: 'plan-1',
    planName: '主推计划',
    planType: 'FULL_SITE',
    productId: 'p1',
    bizDate: '2026-09-15',
    spend: '100.00',
    gmv: '300.00',
    ...p,
  });
}

export function billFlow(b: Raw<BillFlowInput> = {}): BillFlowInput {
  const flowNo = (b.flowNo as string | undefined) ?? next('FLOW-');
  return parseBillFlow({
    id: flowNo,
    tenantId: 't1',
    storeId: 's1',
    platform: 'PDD',
    flowNo,
    orderNo: null,
    rawType: '交易收入',
    feeKind: 'INCOME',
    amount: '50.00',
    occurredAt: '2026-09-20T02:00:00Z',
    ...b,
  });
}
