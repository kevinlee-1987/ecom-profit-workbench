import * as costRecords from '../../costs/repo/cost-record.repo.js';
import type { Db, Tx } from '../../shared/db.js';
import { D, type Dec } from '../../shared/decimal.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { ProfitInputError } from '../core/errors.js';
import { allocateFlowsToLines, type LineShare } from '../core/order-lines.js';
import type { EstimateContext } from '../core/estimate.js';
import { refundRateStats } from '../core/refund-rate.js';
import {
  parseBillFlow,
  parseCostRecord,
  parseFeeRule,
  parseOrder,
  parseSellerFeeRow,
  type BillFlowInput,
  type CostRecordInput,
  type FeeRuleInput,
  type OrderInput,
  type SellerFeeInput,
} from '../core/schemas.js';
import type { RefundRateStats } from '../core/types.js';
import type { StoreProfile } from '../jobs/guard.js';
import { profitPlatform } from '../platforms.js';

/**
 * 从 003 / 004 / 005 的表读取某店铺若干天订单的全部计算输入（005 T016），并通过 core 的 schema 校验。
 * 退款率统计窗口取订单下单日之前 30 天 [d-30, d)，这样重算结果只取决于输入、与重算时间无关。
 * 003 入库时无法识别的退款状态（refundType 为空、refundStatusUnrecognized = true）按「仅退款」计，口径与 mapRefundType() 一致。
 */
type DbLike = Db | Tx;

export interface DayOrder {
  input: OrderInput;
  orderNo: string;
  /** 子订单号（009）；拼多多为空字符串 */
  lineNo: string;
  productId: string;
  skuId: string;
  merchantCode: string | null;
  orderBizDate: string;
}

export interface DayInputs {
  orders: DayOrder[];
  /** 解析失败的订单（跳过计算并告警） */
  invalid: ProfitInputError[];
  billFlows: Map<string, BillFlowInput[]>;
  /** 这一行（订单记录）分到的账单流水：一笔订单多行时按行分摊（009 research R5） */
  flowsFor(o: DayOrder): BillFlowInput[];
  /** 账单类型没有映射的流水条数（告警用） */
  unmappedBillFlows: number;
  /** 商品 × 日的推广花费 */
  promoSpend: Map<string, Dec>;
  /** 推广报表已同步的日期；未同步的日期订单 promoPending = true */
  promoSynced: Set<string>;
  contextFor(o: DayOrder): EstimateContext;
}

export const pdKey = (productId: string, date: string) => `${productId}|${date}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => ymd(new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000));
const toStr = (v: { toString(): string } | null | undefined) => (v === null || v === undefined ? null : v.toString());

export async function loadDayInputs(db: DbLike, scope: TenantScope, storeId: string, store: StoreProfile, dates: readonly string[]): Promise<DayInputs> {
  const sorted = [...new Set(dates)].sort();
  const empty: DayInputs = {
    orders: [],
    invalid: [],
    billFlows: new Map(),
    flowsFor: () => [],
    unmappedBillFlows: 0,
    promoSpend: new Map(),
    promoSynced: new Set(),
    contextFor: () => {
      throw new Error('没有订单');
    },
  };
  if (sorted.length === 0) return empty;
  const dayDates = sorted.map((d) => new Date(`${d}T00:00:00Z`));

  const rows = await db.order.findMany({
    where: { tenantId: scope.tenantId, storeId, bizDate: { in: dayDates }, paidAt: { not: null } },
    orderBy: [{ bizDate: 'asc' }, { orderNo: 'asc' }],
  });
  const orders: DayOrder[] = [];
  const invalid: ProfitInputError[] = [];
  for (const r of rows) {
    try {
      const refundType = r.refundType ?? (r.refundStatusUnrecognized ? 'REFUND_ONLY' : null);
      orders.push({
        input: parseOrder({ ...r, sellerIncome: r.sellerIncome.toString(), refundAmount: toStr(r.refundAmount), refundType }),
        orderNo: r.orderNo,
        lineNo: r.lineNo,
        productId: r.productId,
        skuId: r.skuId,
        merchantCode: r.merchantCode,
        orderBizDate: ymd(r.bizDate),
      });
    } catch (e) {
      if (e instanceof ProfitInputError) invalid.push(e);
      else throw e;
    }
  }
  if (orders.length === 0) return { ...empty, invalid };
  // 平台和店铺类型来自店铺绑定（009）：不从订单推断，也不回落到拼多多
  const platform = profitPlatform(store.platform, store.shopType);

  // 成本：订单用得到的三级键（本店和共用都取，matchCost 负责按店铺筛选）
  const keys = orders.flatMap((o) => [
    ...(o.merchantCode ? [{ keyType: 'MERCHANT_CODE' as const, keyValue: o.merchantCode }] : []),
    { keyType: 'SKU_ID' as const, keyValue: o.skuId },
    { keyType: 'PRODUCT_ID' as const, keyValue: o.productId },
  ]);
  const costs: CostRecordInput[] = (await costRecords.findByKeys(db, scope, keys)).map((c) => parseCostRecord({ ...c, unitCost: c.unitCost.toString() }));

  // 费率：租户覆盖值 + 平台默认值
  // 只取这家店所在平台、店铺类型为空或相同的覆盖值（009：以前不按平台过滤，接入第二个平台后会串）
  const overrides: FeeRuleInput[] = (
    await db.feeRule.findMany({ where: { tenantId: scope.tenantId, platform: store.platform, OR: [{ shopType: null }, ...(store.shopType ? [{ shopType: store.shopType }] : [])] } })
  ).map((r) =>
    parseFeeRule({ ...r, origin: 'OVERRIDE', value: r.value.toString(), calibrated: true }),
  );
  const feeRules = [...platform.feeDefaults, ...overrides];

  // 卖家费用配置（004 维护）
  const sellerFee: SellerFeeInput = {
    rows: (await db.sellerFeeConfig.findMany({ where: { tenantId: scope.tenantId, storeId } })).map((r) =>
      parseSellerFeeRow({
        ...r,
        waybillPerOrder: toStr(r.waybillPerOrder),
        packagingPerUnit: toStr(r.packagingPerUnit),
        returnRecoveryRatio: toStr(r.returnRecoveryRatio),
      }),
    ),
  };

  const refundStats = await refundStatsFor(db, scope, storeId, sorted);

  // 账单流水：按订单号
  const orderNos = [...new Set(orders.map((o) => o.orderNo))];
  const billFlows = new Map<string, BillFlowInput[]>();
  let unmappedBillFlows = 0;
  for (let i = 0; i < orderNos.length; i += 5000) {
    const flows = await db.billFlow.findMany({ where: { tenantId: scope.tenantId, storeId, orderNo: { in: orderNos.slice(i, i + 5000) } } });
    for (const f of flows) {
      const mapped = platform.mapBillType(f.rawType);
      if (mapped.unmapped) unmappedBillFlows++;
      const input = parseBillFlow({ ...f, amount: f.amount.toString(), feeKind: mapped.feeKind });
      const k = f.orderNo ?? '';
      const list = billFlows.get(k);
      if (list) list.push(input);
      else billFlows.set(k, [input]);
    }
  }

  // 一笔订单有多行时，流水按各行的成交收入分到行（只有一行时原样给这一行）；按单收取的费用也按同一比例分到行
  const lineFlows = new Map<string, BillFlowInput[]>();
  const lineShares = new Map<string, LineShare>();
  const linesOf = new Map<string, DayOrder[]>();
  for (const o of orders) linesOf.set(o.orderNo, [...(linesOf.get(o.orderNo) ?? []), o]);
  for (const [orderNo, lines] of linesOf) {
    if (lines.length > 1) {
      const weights = lines.map((l) => l.input.sellerIncome);
      lines.forEach((l, index) => lineShares.set(l.input.id, { weights, index }));
    }
    const flows = billFlows.get(orderNo);
    if (!flows) continue;
    const split = allocateFlowsToLines(
      lines.map((l) => ({ id: l.input.id, lineNo: l.lineNo, income: l.input.sellerIncome })),
      flows,
    );
    for (const [id, list] of split) lineFlows.set(id, list);
  }

  // 推广：商品 × 日的花费，以及推广报表已同步的日期
  const promoSpend = new Map<string, Dec>();
  const promo = await db.promoDaily.findMany({ where: { tenantId: scope.tenantId, storeId, bizDate: { in: dayDates } }, select: { productId: true, bizDate: true, spend: true } });
  for (const p of promo) {
    const k = pdKey(p.productId, ymd(p.bizDate));
    promoSpend.set(k, (promoSpend.get(k) ?? new D(0)).plus(p.spend.toString()));
  }
  const promoSynced = await promoSyncedDates(db, scope, storeId, sorted);

  return {
    orders,
    invalid,
    billFlows,
    flowsFor: (o) => lineFlows.get(o.input.id) ?? [],
    unmappedBillFlows,
    promoSpend,
    promoSynced,
    contextFor: (o) => ({ costs, feeRules, sellerFee, refundStats: refundStats(o.productId, o.orderBizDate), refundableFeeKinds: platform.refundableFeeKinds, shopType: store.shopType, ...(lineShares.has(o.input.id) ? { line: lineShares.get(o.input.id) } : {}) }),
  };
}

/** 退款率：商品和店铺在下单日之前 30 天 [d-30, d) 的已支付订单中，已完成退款的占比 */
async function refundStatsFor(db: DbLike, scope: TenantScope, storeId: string, dates: readonly string[]): Promise<(productId: string, date: string) => RefundRateStats> {
  const from = addDays(dates[0] as string, -30);
  const to = dates[dates.length - 1] as string;
  const recent = await db.order.findMany({
    where: { tenantId: scope.tenantId, storeId, paidAt: { not: null }, bizDate: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${to}T00:00:00Z`) } },
    select: { productId: true, bizDate: true, refundType: true, refundStatusUnrecognized: true },
  });
  const byDay = new Map<string, Array<{ productId: string; refunded: boolean }>>();
  for (const r of recent) {
    const d = ymd(r.bizDate);
    const row = { productId: r.productId, refunded: r.refundType !== null || r.refundStatusUnrecognized };
    const list = byDay.get(d);
    if (list) list.push(row);
    else byDay.set(d, [row]);
  }
  const windows = new Map<string, Array<{ productId: string; refunded: boolean }>>();
  const windowOf = (date: string) => {
    let w = windows.get(date);
    if (!w) {
      w = [];
      for (let i = 1; i <= 30; i++) w.push(...(byDay.get(addDays(date, -i)) ?? []));
      windows.set(date, w);
    }
    return w;
  };
  const memo = new Map<string, RefundRateStats>();
  return (productId, date) => {
    const k = pdKey(productId, date);
    let s = memo.get(k);
    if (!s) {
      s = refundRateStats(productId, windowOf(date));
      memo.set(k, s);
    }
    return s;
  };
}

/** 推广报表已同步的日期：该店铺有成功入库的 PROMO 批次覆盖这一天（插件上报的日期范围或报表内容的覆盖范围） */
async function promoSyncedDates(db: DbLike, scope: TenantScope, storeId: string, dates: readonly string[]): Promise<Set<string>> {
  const from = new Date(`${dates[0]}T00:00:00Z`);
  const to = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
  const batches = await db.ingestBatch.findMany({
    where: {
      tenantId: scope.tenantId,
      storeId,
      kind: 'PROMO',
      status: { in: ['SUCCEEDED', 'PARTIAL'] },
      OR: [
        { coverageFrom: { not: null, lte: to }, coverageTo: { gte: from } },
        { rangeFrom: { lte: to }, rangeTo: { gte: from } },
      ],
    },
    select: { coverageFrom: true, coverageTo: true, rangeFrom: true, rangeTo: true },
  });
  const within = (t: number, a: Date | null, b: Date | null) => a !== null && b !== null && a.getTime() <= t && b.getTime() >= t;
  const synced = new Set<string>();
  for (const d of dates) {
    const t = new Date(`${d}T00:00:00Z`).getTime();
    if (batches.some((b) => within(t, b.rangeFrom, b.rangeTo) || within(t, b.coverageFrom, b.coverageTo))) synced.add(d);
  }
  return synced;
}
