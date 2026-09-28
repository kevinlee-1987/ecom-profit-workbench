import { D } from '../../shared/decimal.js';
import type { Thresholds } from '../thresholds.js';
import type { StoreCheckInput } from '../types.js';
import { FactList, finding, ok, type DraftFinding } from './facts.js';
import { productRef, storeRef } from './refs.js';

/** 利润类清单（contracts/checks.md 第 1 节） */

/** profit.trend：综合利润较对比期下降 ≥ 50% 或由正转负 → HIGH；下降 ≥ 20% → MEDIUM；无对比期 → OK */
export function profitTrend(
  s: { storeId: string | null; label: string; current: { combinedProfit: string; margin: string | null }; compare: { combinedProfit: string } | null; ref?: StoreCheckInput },
  t: Thresholds,
): DraftFinding {
  if (!s.compare) return ok('profit.trend', 'PROFIT', s.storeId);
  const cur = D(s.current.combinedProfit);
  const cmp = D(s.compare.combinedProfit);
  if (!cmp.gt(0)) return ok('profit.trend', 'PROFIT', s.storeId);
  const drop = cmp.minus(cur).div(cmp);
  const turnedNegative = cur.lt(0);
  const severity = turnedNegative || drop.gte(t.profitTrend.high) ? 'HIGH' : drop.gte(t.profitTrend.medium) ? 'MEDIUM' : 'OK';
  if (severity === 'OK') return ok('profit.trend', 'PROFIT', s.storeId);
  const f = new FactList();
  // label 只写通用说明（会发给模型）；店铺用 subject 引用，发送前换成代号。合计（storeId = null）时 label 注明「全部店铺」
  const who = s.ref ? storeRef(s.ref) : undefined;
  const p = s.ref ? '' : '全部店铺';
  const a = f.add('money', cur.toFixed(4), `${p}本期综合利润`, who);
  const b = f.add('money', cmp.toFixed(4), `${p}上期综合利润`, who);
  const c = f.add('pct', drop.toFixed(8), `${p}综合利润下降比例`, who);
  if (s.current.margin !== null) f.add('pct', s.current.margin, `${p}本期利润率`, who);
  return finding({
    checkId: 'profit.trend',
    category: 'PROFIT',
    storeId: s.storeId,
    severity,
    subjects: s.ref ? [storeRef(s.ref)] : [],
    facts: f,
    template: `${s.label}综合利润 ${a}，比上期 ${b} 下降 ${c}`,
  });
}

/** profit.lossProducts：存在综合利润 < 0 的商品；亏损合计 ≥ 本期销售额 5% → HIGH，否则 MEDIUM；最多列 5 个 */
export function lossProducts(s: StoreCheckInput, t: Thresholds): DraftFinding {
  const losing = s.products.filter((p) => D(p.combinedProfit).lt(0)).sort((a, b) => D(a.combinedProfit).comparedTo(b.combinedProfit));
  if (losing.length === 0) return ok('profit.lossProducts', 'PROFIT', s.storeId);
  const total = losing.reduce((acc, p) => acc.plus(D(p.combinedProfit).abs()), D(0));
  const income = D(s.current.income);
  const severity = income.gt(0) && total.div(income).gte(t.lossProductsHighShare) ? 'HIGH' : 'MEDIUM';
  const f = new FactList();
  const n = f.add('count', losing.length, '亏损商品数');
  const sum = f.add('money', total.toFixed(4), '亏损合计');
  const listed = losing.slice(0, t.listLimit);
  const refs = listed.map((p) => productRef(s, p));
  let first = '';
  listed.forEach((p, i) => {
    const ref = refs[i];
    const loss = f.add('money', D(p.combinedProfit).toFixed(4), '综合利润', ref);
    f.add('money', D(p.income).toFixed(4), '销售额', ref);
    if (i === 0) first = `${p.name}（${loss}）`;
  });
  return finding({ checkId: 'profit.lossProducts', category: 'PROFIT', storeId: s.storeId, severity, subjects: refs, facts: f, template: `${n} 个商品亏损，合计 ${sum}，最多的是 ${first}` });
}

/** profit.costCoverage：< 80% → HIGH；< 95% → MEDIUM */
export function costCoverage(s: StoreCheckInput, t: Thresholds): DraftFinding {
  if (s.costCoverage === null) return ok('profit.costCoverage', 'PROFIT', s.storeId);
  const c = D(s.costCoverage);
  const severity = c.lt(t.costCoverage.high) ? 'HIGH' : c.lt(t.costCoverage.medium) ? 'MEDIUM' : 'OK';
  if (severity === 'OK') return ok('profit.costCoverage', 'PROFIT', s.storeId);
  const f = new FactList();
  const r = f.add('pct', s.costCoverage, '成本覆盖率');
  const n = f.add('count', s.missingCostProductCount, '缺成本的商品数');
  return finding({ checkId: 'profit.costCoverage', category: 'PROFIT', storeId: s.storeId, severity, subjects: [storeRef(s)], facts: f, template: `${s.storeName} 成本覆盖率 ${r}，${n} 个商品缺成本，利润不完整` });
}

/** profit.sellerFee：任一店铺面单包材未设置 → MEDIUM；多店合并为一条（storeId 只在只涉及一家店时有值） */
export function sellerFee(stores: readonly StoreCheckInput[]): DraftFinding {
  const hit = stores.filter((s) => s.sellerFeeMissing);
  if (hit.length === 0) return ok('profit.sellerFee', 'PROFIT', stores.length === 1 ? (stores[0]?.storeId ?? null) : null);
  const f = new FactList();
  const n = f.add('count', hit.length, '未设置面单包材的店铺数');
  return finding({ checkId: 'profit.sellerFee', category: 'PROFIT', storeId: hit.length === 1 ? (hit[0]?.storeId ?? null) : null, severity: 'MEDIUM', subjects: hit.map(storeRef), facts: f, template: `${n} 家店（${hit.map((s) => s.storeName).join('、')}）未设置面单、包材，利润偏高` });
}
