import { alert } from '../../shared/alert.js';
import type { Db } from '../../shared/db.js';
import { D, type Dec } from '../../shared/decimal.js';
import type { Redis } from '../../shared/redis.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { allocatePromo } from '../core/allocate-promo.js';
import { computeOrder } from '../core/compute-order.js';
import { ProfitInputError } from '../core/errors.js';
import type { OrderProfitResult } from '../core/types.js';
import type { StoreProfile } from './guard.js';
import { loadDayInputs, pdKey, type DayInputs, type DayOrder } from '../repo/inputs.repo.js';
import { saveResults, type SaveItem, type SaveSummary } from '../repo/order-profit.repo.js';

const shanghaiDate = (d: Date) => new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

export interface RecomputeOptions {
  jobId: string;
  /** 店铺的平台和店铺类型（009） */
  store: StoreProfile;
  reason: string;
  compareRunId?: string;
}

export interface RecomputeSummary extends SaveSummary {
  invalid: number;
}

/**
 * 重算某店铺若干个整天的全部订单（005 T037、T038、T059、T067 共用，research R15）：
 * 订单利润一律由 computeOrder 从输入整体推导，任务只负责找出受影响的日期。以「天」为单位重算，
 * 保证同一 (商品, 日) 的推广分摊始终基于当天全部订单。
 *
 * 1. 不带推广费计算一遍，得到每笔订单当前口径的成交收入
 * 2. 推广报表已同步的日期：按 (商品, 日) 把花费按收入比例分摊（最大余数法）；没有订单的花费写入 UnallocatedPromo
 * 3. 带上推广份额再算一遍（未同步的日期 promoPending = true），保存有变化的结果
 */
export async function recomputeDays(db: Db, redis: Redis, scope: TenantScope, storeId: string, runId: string, dates: readonly string[], opt: RecomputeOptions): Promise<RecomputeSummary> {
  const inputs = await loadDayInputs(db, scope, storeId, opt.store, dates);
  const invalid = [...inputs.invalid];

  // 第 1 遍：不带推广费
  const first = new Map<string, OrderProfitResult>();
  const ok: DayOrder[] = [];
  for (const o of inputs.orders) {
    try {
      first.set(o.input.id, compute(inputs, o, null));
      ok.push(o);
    } catch (e) {
      if (e instanceof ProfitInputError) invalid.push(e);
      else throw e;
    }
  }

  // 推广分摊
  const groups = new Map<string, DayOrder[]>();
  for (const o of ok) {
    const k = pdKey(o.productId, o.orderBizDate);
    const g = groups.get(k);
    if (g) g.push(o);
    else groups.set(k, [o]);
  }
  const shares = new Map<string, Dec>();
  const unallocated = new Map<string, Dec>();
  for (const [k, list] of groups) {
    const date = k.slice(k.lastIndexOf('|') + 1);
    if (!inputs.promoSynced.has(date)) continue;
    const spend = inputs.promoSpend.get(k) ?? new D(0);
    const r = allocatePromo(
      spend,
      list.map((o) => ({ orderId: o.input.id, income: (first.get(o.input.id) as OrderProfitResult).income })),
    );
    for (const [orderId, share] of r.allocations) shares.set(orderId, share);
    if (!r.unallocated.isZero()) unallocated.set(k, r.unallocated);
  }
  for (const [k, spend] of inputs.promoSpend) if (!groups.has(k) && !spend.isZero()) unallocated.set(k, spend);
  await replaceUnallocated(db, scope, storeId, dates, unallocated);

  // 第 2 遍：带推广份额
  const items: SaveItem[] = [];
  for (const o of ok) {
    const synced = inputs.promoSynced.has(o.orderBizDate);
    const result = compute(inputs, o, synced ? (shares.get(o.input.id) ?? new D(0)) : null);
    const flows = inputs.billFlows.get(o.orderNo) ?? [];
    const last = flows.reduce<Date | null>((m, f) => (!m || f.occurredAt > m ? f.occurredAt : m), null);
    items.push({
      result,
      orderNo: o.orderNo,
      productId: o.productId,
      skuId: o.skuId,
      merchantCode: o.merchantCode,
      orderBizDate: o.orderBizDate,
      settlementBizDate: result.actualProfit !== null && last ? shanghaiDate(last) : null,
    });
  }
  const saved = await saveResults(db, scope, storeId, runId, items, opt);

  if (invalid.length > 0) {
    await alert(redis, {
      code: 'PROFIT_INPUT_ERROR',
      tenantId: scope.tenantId,
      storeId,
      details: { count: invalid.length, entity: invalid[0]?.entity ?? '', field: invalid[0]?.field ?? '' },
    });
  }
  if (inputs.unmappedBillFlows > 0) {
    await alert(redis, { code: 'UNRECOGNIZED_ENUM', tenantId: scope.tenantId, storeId, kind: 'BILL', details: { fields: ['billType'], billTypeRows: inputs.unmappedBillFlows } });
  }
  return { ...saved, invalid: invalid.length };
}

function compute(inputs: DayInputs, o: DayOrder, promoShare: Dec | null): OrderProfitResult {
  return computeOrder({ ...inputs.contextFor(o), order: o.input, promoShare, billFlows: inputs.billFlows.get(o.orderNo) ?? [] });
}

/** 未分摊推广费（data-model C7）：按天整体替换 */
async function replaceUnallocated(db: Db, scope: TenantScope, storeId: string, dates: readonly string[], values: Map<string, Dec>): Promise<void> {
  const dayDates = [...new Set(dates)].map((d) => new Date(`${d}T00:00:00Z`));
  await db.$transaction([
    db.unallocatedPromo.deleteMany({ where: { tenantId: scope.tenantId, storeId, bizDate: { in: dayDates } } }),
    db.unallocatedPromo.createMany({
      data: [...values].map(([k, amount]) => {
        const i = k.lastIndexOf('|');
        return { tenantId: scope.tenantId, storeId, productId: k.slice(0, i), bizDate: new Date(`${k.slice(i + 1)}T00:00:00Z`), amount: amount.toFixed(4) };
      }),
    }),
  ]);
}
