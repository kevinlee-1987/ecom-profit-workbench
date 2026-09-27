import { D, sum, type Dec } from '../../shared/decimal.js';
import type { ComponentResult, OrderProfitResult } from './types.js';

/** 费用项金额统一保留 4 位小数（与数据库 Decimal(18,4) 一致），保证入库后合计仍然等于各项之和 */
export const round4 = (d: Dec): Dec => d.toDecimalPlaces(4);

export const str = (d: Dec): string => d.toString();

/** 根据费用项重新计算合计（不变量 2、3） */
export function withTotals(r: OrderProfitResult): OrderProfitResult {
  const estimated = r.components.filter((c) => c.basis === 'ESTIMATED');
  const actual = r.components.filter((c) => c.basis === 'ACTUAL');
  const estimatedProfit = sum(estimated.map((c) => c.amount));
  const promo = sum(estimated.filter((c) => c.feeKind === 'PROMO').map((c) => c.amount));
  return {
    ...r,
    estimatedProfit,
    prePromoProfit: estimatedProfit.minus(promo),
    actualProfit: actual.length > 0 ? sum(actual.map((c) => c.amount)) : null,
  };
}

export function component(
  feeKind: ComponentResult['feeKind'],
  amount: Dec,
  source: ComponentResult['source'],
  params: Record<string, string>,
  basis: ComponentResult['basis'] = 'ESTIMATED',
): ComponentResult {
  return { feeKind, basis, amount: round4(amount), source, params };
}

export const ZERO: Dec = new D(0);
