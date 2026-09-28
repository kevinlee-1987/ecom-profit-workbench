import { D } from '../../shared/decimal.js';
import { THRESHOLDS, type Thresholds } from '../thresholds.js';
import type { CheckInput, Finding, StoreCheckInput } from '../types.js';
import { highRefund, refundTrend } from './aftersales.js';
import { convTrend, lowPayConv } from './conversion.js';
import { rebuilding, syncStale, variance } from './data-quality.js';
import { insufficient, type DraftFinding } from './facts.js';
import { costCoverage, lossProducts, profitTrend, sellerFee } from './profit.js';
import { lossPlans, lossPlansForStore, lossWithoutPromo, nearBreakeven } from './roi.js';

/**
 * 体检清单（007 T008、contracts/checks.md）：结论全部由规则计算，不由大模型判断（FR-002）。
 * - 每个清单项按店分别判定；多店时另给 profit.trend、roi.lossPlans 的合计结论（storeId = null）
 * - profit.sellerFee、data.rebuilding 是店铺设置 / 状态类提示，所有店铺合并为一条（涉及多家店时 storeId = null）
 * - 没有任何数据的店铺只产生一条 INSUFFICIENT_DATA
 * - Fact 按 Finding 顺序统一编号 F1、F2…，模板中的局部引用 {#i} 同时换成 {Fn}
 */
function storeChecks(s: StoreCheckInput, input: CheckInput, t: Thresholds): DraftFinding[] {
  if (!s.hasAnyData) return [insufficient('store.noData', 'DATA_QUALITY', s.storeId, `${s.storeName} 在所选统计期内没有数据`)];
  return [
    profitTrend({ storeId: s.storeId, label: `${s.storeName} `, current: s.current, compare: input.hasCompare ? s.compare : null, ref: s }, t),
    lossProducts(s, t),
    costCoverage(s, t),
    lossPlansForStore(s, t),
    lossWithoutPromo(s, t),
    nearBreakeven(s, t),
    lowPayConv(s, t),
    convTrend(s, t),
    highRefund(s, t),
    refundTrend(s, t),
    syncStale(s),
    variance(s, t),
  ];
}

function totals(input: CheckInput, t: Thresholds): DraftFinding[] {
  const withData = input.stores.filter((s) => s.hasAnyData);
  if (input.stores.length < 2 || withData.length === 0) return [];
  const sum = (pick: (s: StoreCheckInput) => string | undefined) => withData.reduce((a, s) => a.plus(pick(s) ?? 0), D(0)).toFixed(4);
  const compare = input.hasCompare && withData.every((s) => s.compare) ? { combinedProfit: sum((s) => s.compare?.combinedProfit) } : null;
  return [
    profitTrend({ storeId: null, label: '全部店铺', current: { combinedProfit: sum((s) => s.current.combinedProfit), margin: null }, compare }, t),
    lossPlans(null, withData.flatMap((s) => s.plans.map((p) => ({ ...p, store: s }))), t),
  ];
}

export function runChecks(input: CheckInput, t: Thresholds = THRESHOLDS): Finding[] {
  const withData = input.stores.filter((s) => s.hasAnyData);
  const merged = withData.length > 0 ? [sellerFee(withData), rebuilding(withData)] : [];
  const drafts = [...totals(input, t), ...input.stores.flatMap((s) => storeChecks(s, input, t)), ...merged];
  let next = 1;
  return drafts.map((d) => {
    if (d.facts.length > t.maxFacts) throw new Error(`${d.checkId} 的 Fact 超过 ${t.maxFacts} 个`);
    const keys = d.facts.map(() => `F${next++}`);
    return {
      ...d,
      facts: d.facts.map((f, i) => ({ ...f, key: keys[i] as string })),
      template: d.template.replace(/\{#(\d+)\}/g, (_, i: string) => `{${keys[Number(i)]}}`),
    };
  });
}

/** 报告问题列表的排序：严重程度 */
export const SEVERITY_RANK: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2, OK: 3, INSUFFICIENT_DATA: 4 };
