import type { Dec } from '../../shared/decimal.js';
import { estimateOrder, type EstimateContext } from './estimate.js';
import { reconcileOrder } from './reconcile.js';
import { applyRefund } from './refund.js';
import { component, str, withTotals } from './result.js';
import type { BillFlowInput, OrderInput } from './schemas.js';
import type { OrderProfitResult } from './types.js';

export interface ComputeOrderInput extends EstimateContext {
  order: OrderInput;
  /** 该订单分摊到的推广费；null 表示当日推广报表尚未同步 */
  promoShare: Dec | null;
  billFlows: readonly BillFlowInput[];
}

/**
 * 订单利润的唯一入口（contracts/core.md、research R15）：每次都从输入整体推导，
 * 依次执行 预估 → 加推广份额 → 退款冲回 → 账单对账，结果与订单当前状态无关。
 */
export function computeOrder(input: ComputeOrderInput): OrderProfitResult {
  let r = estimateOrder(input.order, input);

  if (input.promoShare !== null) {
    r = {
      ...r,
      promoPending: false,
      components: [
        ...r.components,
        component('PROMO', input.promoShare.negated(), 'PROMO_REPORT', { promoShare: str(input.promoShare) }),
      ],
    };
  }

  r = applyRefund(withTotals(r), input.order, input.sellerFee);

  return reconcileOrder(withTotals(r), input.billFlows);
}
