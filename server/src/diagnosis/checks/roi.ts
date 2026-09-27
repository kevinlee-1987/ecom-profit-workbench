import { D } from '../../shared/decimal.js';
import type { Thresholds } from '../thresholds.js';
import type { StoreCheckInput } from '../types.js';
import { FactList, finding, insufficient, ok, type DraftFinding } from './facts.js';
import { planRef, productRef } from './refs.js';

/** 推广 ROI 类清单（contracts/checks.md 第 2 节） */
const LOSS = ['LOSS', 'SPEND_NO_SALES'];
type Plan = StoreCheckInput['plans'][number] & { store: Pick<StoreCheckInput, 'storeId' | 'storeName'> };

/** roi.lossPlans：存在亏钱计划 → HIGH；最多列 5 个（按估算亏损）；storeId = null 时为多店合计 */
export function lossPlans(storeId: string | null, plans: Plan[], t: Thresholds): DraftFinding {
  const losing = plans.filter((p) => LOSS.includes(p.verdict)).sort((a, b) => D(b.estimatedLoss ?? 0).comparedTo(D(a.estimatedLoss ?? 0)));
  if (losing.length === 0) return ok('roi.lossPlans', 'ROI', storeId);
  const f = new FactList();
  const n = f.add('count', losing.length, '亏钱计划数');
  const sum = f.add('money', losing.reduce((a, p) => a.plus(p.estimatedLoss ?? 0), D(0)).toFixed(4), '估算亏损合计');
  const listed = losing.slice(0, t.listLimit);
  const refs = listed.map((p) => planRef(p.store, p));
  const parts: string[] = [];
  listed.forEach((p, i) => {
    const ref = refs[i];
    f.add('money', p.spend, '花费', ref);
    const actual = p.actualRoi !== null ? f.add('roi', p.actualRoi, '实际 ROI', ref) : null;
    const be = p.breakevenRoi !== null ? f.add('roi', p.breakevenRoi, '保本 ROI', ref) : null;
    if (p.estimatedLoss !== null) f.add('money', p.estimatedLoss, '估算亏损', ref);
    const sug = p.suggestedMinRoi !== null ? f.add('roi', p.suggestedMinRoi, '建议最低目标 ROI', ref) : null;
    if (p.verdict === 'SPEND_NO_SALES') parts.push(`${p.name} 有花费无成交`);
    else if (actual && be) parts.push(`${p.name} 实际 ROI ${actual}，低于保本 ${be}${sug ? `，建议目标 ROI 不低于 ${sug}` : ''}`);
    else parts.push(`${p.name} 在亏钱`);
  });
  return finding({ checkId: 'roi.lossPlans', category: 'ROI', storeId, severity: 'HIGH', subjects: refs, facts: f, template: `${n} 个推广计划在亏钱，合计约亏 ${sum}；${parts.join('；')}` });
}

export function lossPlansForStore(s: StoreCheckInput, t: Thresholds): DraftFinding {
  if (!s.hasPromoData) return insufficient('roi.lossPlans', 'ROI', s.storeId, `${s.storeName} 本期没有推广数据`);
  return lossPlans(s.storeId, s.plans.map((p) => ({ ...p, store: s })), t);
}

/** roi.lossWithoutPromo：存在「不推广也亏损」的商品 → HIGH */
export function lossWithoutPromo(s: StoreCheckInput, t: Thresholds): DraftFinding {
  if (s.lossWithoutPromoProducts.length === 0) return ok('roi.lossWithoutPromo', 'ROI', s.storeId);
  const f = new FactList();
  const listed = s.lossWithoutPromoProducts.slice(0, t.listLimit);
  const refs = listed.map((p) => productRef(s, p));
  const parts = listed.map((p, i) => {
    const m = p.prePromoMargin !== null ? f.add('pct', p.prePromoMargin, '推广前利润率', refs[i]) : null;
    return m ? `${p.name}（推广前利润率 ${m}）` : p.name;
  });
  return finding({ checkId: 'roi.lossWithoutPromo', category: 'ROI', storeId: s.storeId, severity: 'HIGH', subjects: refs, facts: f, template: `${parts.join('、')} 不推广也亏损，请先检查成本和售价` });
}

/** roi.nearBreakeven：存在接近保本的计划 → LOW */
export function nearBreakeven(s: StoreCheckInput, t: Thresholds): DraftFinding {
  const near = s.plans.filter((p) => p.verdict === 'NEAR_BREAKEVEN').slice(0, t.listLimit);
  if (near.length === 0) return ok('roi.nearBreakeven', 'ROI', s.storeId);
  const f = new FactList();
  const refs = near.map((p) => planRef(s, p));
  const parts = near.map((p, i) => {
    const a = p.actualRoi !== null ? f.add('roi', p.actualRoi, '实际 ROI', refs[i]) : '';
    const b = p.breakevenRoi !== null ? f.add('roi', p.breakevenRoi, '保本 ROI', refs[i]) : '';
    return `${p.name} 接近保本（实际 ${a}、保本 ${b}）`;
  });
  return finding({ checkId: 'roi.nearBreakeven', category: 'ROI', storeId: s.storeId, severity: 'LOW', subjects: refs, facts: f, template: parts.join('；') });
}
