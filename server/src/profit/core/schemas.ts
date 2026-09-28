import { z } from 'zod';
import { money, type Dec } from '../../shared/decimal.js';
import { ProfitInputError } from './errors.js';
import { FEE_KINDS, PLATFORM_FEE_KINDS, REFUND_TYPES } from './types.js';

/**
 * 利润引擎入口的输入校验（data-model A1–A4、B1–B2，G 节）。
 * 金额字段在上游以字符串传入，这里转成 Decimal；缺字段或类型不符时抛 ProfitInputError。
 */

const MONEY = /^-?\d+(\.\d+)?$/;
const moneyStr = z.string().regex(MONEY, '不是合法的金额').transform((s): Dec => money(s));
const nonNegativeMoney = moneyStr.refine((d) => !d.isNegative(), '不能为负数');
const ratio01 = moneyStr.refine((d) => d.gte(0) && d.lte(1), '必须在 0 到 1 之间');
const date = z.coerce.date();
const bizDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '必须是 YYYY-MM-DD');
const id = z.string().min(1);

/** A1. Order（003） */
export const orderSchema = z.object({
  id,
  tenantId: id,
  storeId: id,
  platform: id,
  orderNo: id,
  /** 009：子订单号；拼多多为空字符串 */
  lineNo: z.string().optional(),
  orderedAt: date,
  paidAt: date.nullable(),
  shippedAt: date.nullable().optional(),
  receivedAt: date.nullable().optional(),
  productId: id,
  skuId: id,
  merchantCode: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  quantity: z.number().int().min(1, 'quantity 必须 ≥ 1'),
  sellerIncome: moneyStr,
  province: z.string(),
  refundType: z.enum(REFUND_TYPES).nullable().optional(),
  refundAmount: nonNegativeMoney.nullable().optional(),
  refundedAt: date.nullable().optional(),
  goodsReturned: z.boolean().nullable().optional(),
});
export type OrderInput = z.output<typeof orderSchema>;

/** A2. BillFlow（003）；feeKind 已由适配器从 rawType 映射 */
export const billFlowSchema = z.object({
  id,
  tenantId: id,
  storeId: id,
  platform: id,
  flowNo: id,
  orderNo: z.string().nullable().optional(),
  /** 009：流水能对上的子订单号【M0：淘宝账单是否带子订单号】；没有时按订单号分摊到各行 */
  lineNo: z.string().nullable().optional(),
  rawType: id,
  feeKind: z.enum(FEE_KINDS),
  amount: moneyStr,
  occurredAt: date,
});
export type BillFlowInput = z.output<typeof billFlowSchema>;

/** A3. PromoDaily（003） */
export const promoDailySchema = z.object({
  tenantId: id,
  storeId: id,
  planId: id,
  planName: z.string(),
  // 取值由平台注册表决定（009），入库时已按平台校验
  planType: z.string().min(1),
  productId: id,
  bizDate,
  spend: nonNegativeMoney,
  gmv: nonNegativeMoney,
});
export type PromoDailyInput = z.output<typeof promoDailySchema>;

/** A4. CostRecord（004） */
export const costRecordSchema = z
  .object({
    id,
    tenantId: id,
    storeId: z.string().nullable().optional(),
    keyType: z.enum(['MERCHANT_CODE', 'SKU_ID', 'PRODUCT_ID']),
    keyValue: id,
    unitCost: nonNegativeMoney,
    effectiveFrom: date,
  })
  .superRefine((c, ctx) => {
    if (c.keyType !== 'MERCHANT_CODE' && !c.storeId) {
      ctx.addIssue({ code: 'custom', path: ['storeId'], message: 'SKU_ID 和 PRODUCT_ID 必须有 storeId' });
    }
  });
export type CostRecordInput = z.output<typeof costRecordSchema>;

/** B1. FeeRule：适配器默认值（origin = DEFAULT，不入库）或租户覆盖（origin = OVERRIDE） */
export const feeRuleSchema = z.object({
  id,
  origin: z.enum(['DEFAULT', 'OVERRIDE']),
  platform: id,
  /** 009：为空表示这个平台的所有店铺类型 */
  shopType: z.string().nullable().optional(),
  storeId: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  feeKind: z.enum(PLATFORM_FEE_KINDS),
  method: z.enum(['RATE_OF_INCOME', 'FIXED_PER_ORDER']),
  value: nonNegativeMoney,
  effectiveFrom: date,
  /** 适配器默认值在 M0 校准前为 false；租户自己设置的覆盖值视为已确认 */
  calibrated: z.boolean().default(true),
});
export type FeeRuleInput = z.output<typeof feeRuleSchema>;

/** B2. SellerFeeConfig（004）的一行。productId 为空表示店铺默认值；商品覆盖行的字段为空时沿用店铺默认值 */
export const sellerFeeRowSchema = z
  .object({
    id,
    storeId: id,
    productId: z.string().nullable().optional(),
    waybillPerOrder: nonNegativeMoney.nullable().optional(),
    packagingPerUnit: nonNegativeMoney.nullable().optional(),
    returnRecoveryRatio: ratio01.nullable().optional(),
    effectiveFrom: date,
  })
  .superRefine((r, ctx) => {
    if (!r.productId) {
      for (const f of ['waybillPerOrder', 'packagingPerUnit', 'returnRecoveryRatio'] as const) {
        if (r[f] === null || r[f] === undefined) {
          ctx.addIssue({ code: 'custom', path: [f], message: '店铺默认行的三个字段都必须有值' });
        }
      }
    }
  });
export type SellerFeeRow = z.output<typeof sellerFeeRowSchema>;

/** 一家店铺的卖家费用配置：全部历史行（按 effectiveFrom 取当时生效的值） */
export interface SellerFeeInput {
  rows: SellerFeeRow[];
}

function parseWith<S extends z.ZodType>(schema: S, entity: string, raw: unknown, recordId: string): z.output<S> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.map(String).join('.') || '(root)';
  const top = issue?.path[0];
  const value = raw !== null && typeof raw === 'object' && top !== undefined ? (raw as Record<PropertyKey, unknown>)[top] : undefined;
  const missing = value === undefined || (value === null && issue?.code === 'invalid_type');
  throw new ProfitInputError(entity, field, recordId, missing ? undefined : issue?.message);
}

function idOf(raw: unknown, ...keys: string[]): string {
  if (raw === null || typeof raw !== 'object') return '(未知)';
  const r = raw as Record<string, unknown>;
  for (const k of keys) {
    const v = r[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return '(未知)';
}

export const parseOrder = (raw: unknown): OrderInput => parseWith(orderSchema, '订单', raw, idOf(raw, 'orderNo', 'id'));
export const parseBillFlow = (raw: unknown): BillFlowInput =>
  parseWith(billFlowSchema, '账单流水', raw, idOf(raw, 'flowNo', 'id'));
export const parsePromoDaily = (raw: unknown): PromoDailyInput =>
  parseWith(promoDailySchema, '推广日数据', raw, [idOf(raw, 'planId'), idOf(raw, 'productId'), idOf(raw, 'bizDate')].join(':'));
export const parseCostRecord = (raw: unknown): CostRecordInput =>
  parseWith(costRecordSchema, '成本记录', raw, idOf(raw, 'id'));
export const parseFeeRule = (raw: unknown): FeeRuleInput => parseWith(feeRuleSchema, '费率规则', raw, idOf(raw, 'id'));
export const parseSellerFeeRow = (raw: unknown): SellerFeeRow =>
  parseWith(sellerFeeRowSchema, '卖家费用配置', raw, idOf(raw, 'id'));
