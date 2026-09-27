import { D, sum, type Dec } from '../../shared/decimal.js';
import { component, withTotals } from './result.js';
import type { BillFlowInput } from './schemas.js';
import type { ComponentResult, FeeKind, OrderProfitResult } from './types.js';

/** 卖家侧成本：不在平台账单里，结算后实际值与预估值相同（data-model F、research R11） */
export const SELLER_SIDE_KINDS: ReadonlySet<FeeKind> = new Set(['GOODS_COST', 'WAYBILL', 'PACKAGING', 'PROMO']);

/**
 * 用账单流水对账（FR-014、research R11），生成 ACTUAL 口径的费用项：
 * - 平台部分：按费用类型汇总账单流水（收入、技术服务费、扣点、运费险、退款等），来源为账单
 * - 卖家侧部分：商品成本、面单、包材、推广费照搬预估值；冲回时再加上卖家侧的冲回金额
 * 平台结算净额 = 全部流水之和（不变量 3）；实际利润 = 平台结算净额 + 卖家侧各项（成本为负数），不含预估售后损耗。
 * 状态：冲回的订单保持冲回，只更新金额；其他订单变为实际（路径由 expandPath 展开）。
 */
export function reconcileOrder(current: OrderProfitResult, flows: readonly BillFlowInput[]): OrderProfitResult {
  if (flows.length === 0) return current;

  const estimated = current.components.filter((c) => c.basis === 'ESTIMATED');
  const byKind = new Map<FeeKind, BillFlowInput[]>();
  for (const f of flows) byKind.set(f.feeKind, [...(byKind.get(f.feeKind) ?? []), f]);

  const actual: ComponentResult[] = [];
  for (const [kind, list] of byKind) {
    actual.push(
      component(
        kind,
        sum(list.map((f) => f.amount)),
        'BILL',
        { flowNos: list.map((f) => f.flowNo).join(','), count: String(list.length) },
        'ACTUAL',
      ),
    );
  }

  for (const c of estimated) {
    if (!SELLER_SIDE_KINDS.has(c.feeKind)) continue;
    const existing = actual.find((a) => a.feeKind === c.feeKind);
    if (existing) {
      existing.amount = existing.amount.plus(c.amount);
    } else {
      actual.push({ ...c, basis: 'ACTUAL' });
    }
  }

  const reversal = estimated.find((c) => c.feeKind === 'REFUND_REVERSAL');
  const sellerSideReversed = reversal ? new D(reversal.params['sellerSideReversed'] ?? '0') : new D(0);
  if (reversal && !sellerSideReversed.isZero()) {
    actual.push(component('REFUND_REVERSAL', sellerSideReversed, 'REFUND', { ...reversal.params, part: 'SELLER_SIDE' }, 'ACTUAL'));
  }

  const platformSettlementNet: Dec = sum(flows.map((f) => f.amount));
  return withTotals({
    ...current,
    status: current.status === 'REVERSED' ? 'REVERSED' : 'ACTUAL',
    platformSettlementNet,
    components: [...estimated, ...actual],
  });
}
