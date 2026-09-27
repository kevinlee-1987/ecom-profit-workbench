import { D, largestRemainder, sum, type Dec } from '../../shared/decimal.js';
import type { BreakevenFlag, PlanVerdict } from './types.js';

/** |实际 ROI − 保本 ROI| ≤ 10% × 保本 ROI 时判为接近保本（research R8） */
const NEAR_BAND = new D('0.1');

export interface PlanProductDetail {
  productId: string;
  spend: Dec | null;
  gmv: Dec;
  /** 推广成交额占比，各商品之和严格等于 1（成交额全为 0 时都为 0） */
  gmvShare: Dec;
  breakevenRoi: Dec | null;
  flag: BreakevenFlag;
}

export interface PlanVerdictResult {
  actualRoi: Dec | null;
  breakevenRoi: Dec | null;
  verdict: PlanVerdict;
  estimatedLoss: Dec | null;
  suggestedMinRoi: Dec | null;
  lossPer100: Dec | null;
  lossWithoutPromo: boolean;
  productDetail: PlanProductDetail[];
}

/**
 * 推广计划盈亏判定（FR-011..013、research R8、contracts/core.md 不变量 5）。
 * - 计划保本 ROI = Σ推广成交额 ÷ Σ(推广成交额 × 商品推广前利润率)
 * - 估算亏损 = 花费 − Σ(推广成交额 × 利润率)；建议最低目标 ROI = 保本 ROI 向上取 2 位小数
 * - Σ(推广成交额 × 利润率) ≤ 0：推得越多亏得越多，判为亏钱并标记 lossWithoutPromo，不给保本 ROI 和建议
 * margins：商品推广前利润率，null 表示未知（没有有成本的订单）
 */
export function planVerdict(
  plan: { spend: Dec; items: ReadonlyArray<{ productId: string; gmv: Dec; spend?: Dec }> },
  margins: ReadonlyMap<string, Dec | null>,
): PlanVerdictResult {
  const gmv = sum(plan.items.map((i) => i.gmv));
  const shares = largestRemainder(new D(1), plan.items.map((i) => i.gmv), '0.00000001').parts;
  const productDetail: PlanProductDetail[] = plan.items.map((i, idx) => {
    const m = margins.get(i.productId) ?? null;
    return {
      productId: i.productId,
      spend: i.spend ?? null,
      gmv: i.gmv,
      gmvShare: shares[idx] ?? new D(0),
      breakevenRoi: m !== null && m.gt(0) ? new D(1).div(m) : null,
      flag: m === null ? 'INSUFFICIENT_DATA' : m.lte(0) ? 'LOSS_WITHOUT_PROMO' : 'OK',
    };
  });
  const base = { productDetail, suggestedMinRoi: null, lossWithoutPromo: false };

  if (plan.spend.isZero()) {
    return { ...base, actualRoi: null, breakevenRoi: null, verdict: 'NO_SPEND', estimatedLoss: null, lossPer100: null };
  }
  const actualRoi = gmv.div(plan.spend);
  const per100 = (loss: Dec) => loss.div(plan.spend).times(100);

  if (gmv.isZero()) {
    return {
      ...base,
      actualRoi,
      breakevenRoi: null,
      verdict: 'SPEND_NO_SALES',
      estimatedLoss: plan.spend,
      lossPer100: per100(plan.spend),
    };
  }

  const sold = plan.items.filter((i) => i.gmv.gt(0));
  if (sold.some((i) => (margins.get(i.productId) ?? null) === null)) {
    return { ...base, actualRoi, breakevenRoi: null, verdict: 'UNKNOWN', estimatedLoss: null, lossPer100: null };
  }

  const covered = sum(sold.map((i) => i.gmv.times(margins.get(i.productId) as Dec)));
  const estimatedLoss = plan.spend.minus(covered);

  if (covered.lte(0)) {
    return {
      ...base,
      actualRoi,
      breakevenRoi: null,
      verdict: 'LOSS',
      estimatedLoss,
      lossPer100: per100(estimatedLoss),
      lossWithoutPromo: true,
    };
  }

  const breakevenRoi = gmv.div(covered);
  if (actualRoi.minus(breakevenRoi).abs().lte(breakevenRoi.times(NEAR_BAND))) {
    return { ...base, actualRoi, breakevenRoi, verdict: 'NEAR_BREAKEVEN', estimatedLoss: null, lossPer100: null };
  }
  if (actualRoi.lt(breakevenRoi)) {
    return {
      ...base,
      actualRoi,
      breakevenRoi,
      verdict: 'LOSS',
      estimatedLoss,
      lossPer100: per100(estimatedLoss),
      suggestedMinRoi: breakevenRoi.toDecimalPlaces(2, D.ROUND_UP),
    };
  }
  return { ...base, actualRoi, breakevenRoi, verdict: 'PROFIT', estimatedLoss: null, lossPer100: null };
}
