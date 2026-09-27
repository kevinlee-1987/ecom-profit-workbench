import { D, sum, type Dec } from '../../shared/decimal.js';
import { component, round4, str, withTotals } from './result.js';
import type { OrderInput, SellerFeeInput } from './schemas.js';
import { resolveSellerFee } from './seller-fee.js';
import { transition } from './state-machine.js';
import { PLATFORM_FEE_KINDS, type FeeKind, type OrderProfitResult } from './types.js';

/**
 * 按退款类型冲回利润（FR-017，data-model F 的「冲回」列）。在加推广份额之后、对账之前调用。
 * - 发货前退款：除推广费外全部冲回
 * - 仅退款：只冲回成交收入
 * - 退货退款：冲回成交收入；货已退回时按可回收比例冲回商品成本；面单、包材、推广费保留为损失
 * - 部分退款：只冲回退款金额，状态不变
 * 冲回合并成一个 REFUND_REVERSAL 费用项（来源为退款），params 记录每一部分；
 * 发生实际退款后移除预估售后损耗。冲回的卖家侧部分（成本、面单、包材）记为 sellerSideReversed，供对账使用。
 */
export function applyRefund(current: OrderProfitResult, o: OrderInput, sellerFee: SellerFeeInput): OrderProfitResult {
  const type = o.refundType;
  if (!type) return current;

  const estimated = current.components.filter((c) => c.basis === 'ESTIMATED' && c.feeKind !== 'REFUND_LOSS_EST');
  const cost = (kind: FeeKind): Dec => sum(estimated.filter((c) => c.feeKind === kind).map((c) => c.amount.negated()));
  const income = sum(estimated.filter((c) => c.feeKind === 'INCOME').map((c) => c.amount));
  const ratio = resolveSellerFee(sellerFee, o.productId, o.orderedAt).returnRecoveryRatio.value;

  const zero = new D(0);
  let incomeReversed = zero;
  let goodsCostReversed = zero;
  let waybillReversed = zero;
  let packagingReversed = zero;
  let platformFeesReversed = zero;

  switch (type) {
    case 'BEFORE_SHIP':
      incomeReversed = income;
      goodsCostReversed = cost('GOODS_COST');
      waybillReversed = cost('WAYBILL');
      packagingReversed = cost('PACKAGING');
      platformFeesReversed = sum(PLATFORM_FEE_KINDS.map((k) => cost(k)));
      break;
    case 'REFUND_ONLY':
      incomeReversed = income;
      break;
    case 'RETURN_REFUND':
      incomeReversed = income;
      goodsCostReversed = o.goodsReturned ? round4(cost('GOODS_COST').times(ratio)) : zero;
      break;
    case 'PARTIAL':
      incomeReversed = D.min(o.refundAmount ?? zero, D.max(income, 0));
      break;
  }

  const sellerSideReversed = goodsCostReversed.plus(waybillReversed).plus(packagingReversed);
  const amount = incomeReversed.negated().plus(sellerSideReversed).plus(platformFeesReversed);

  const reversal = component('REFUND_REVERSAL', amount, 'REFUND', {
    refundType: type,
    incomeReversed: str(incomeReversed),
    goodsCostReversed: str(goodsCostReversed),
    waybillReversed: str(waybillReversed),
    packagingReversed: str(packagingReversed),
    platformFeesReversed: str(platformFeesReversed),
    // 可回收比例只影响退货退款；只在这种情况下记录，改比例时其他退款订单的结果（含参数快照）不变（FR-020）
    ...(type === 'RETURN_REFUND' ? { returnRecoveryRatio: str(ratio) } : {}),
    goodsReturned: String(o.goodsReturned ?? false),
    sellerSideReversed: str(sellerSideReversed),
    refundAmount: str(o.refundAmount ?? zero),
  });

  let status = current.status;
  if (type !== 'PARTIAL') {
    transition(current.status, 'REVERSED');
    status = 'REVERSED';
  }

  return withTotals({
    ...current,
    status,
    income: current.income.minus(incomeReversed),
    components: [...estimated, reversal],
  });
}
