import { D, type Dec } from '../../shared/decimal.js';
import type { Thresholds } from '../thresholds.js';
import type { StoreCheckInput } from '../types.js';
import { FactList, finding, ok, type DraftFinding } from './facts.js';
import { productRef, storeRef } from './refs.js';

/** 售后类清单（contracts/checks.md 第 4 节） */

function shopRate(rows: Array<{ orders: number; refundOrders: number }>): Dec | null {
  const o = rows.reduce((a, r) => a + r.orders, 0);
  return o === 0 ? null : D(rows.reduce((a, r) => a + r.refundOrders, 0)).div(o);
}

/** after.highRefund：订单 ≥ 20 且退款率 ≥ max(店铺 × 1.5, 店铺 + 5 个百分点)；≥ 店铺 × 2 → HIGH，否则 MEDIUM */
export function highRefund(s: StoreCheckInput, t: Thresholds): DraftFinding {
  const shop = shopRate(s.refunds);
  if (shop === null) return ok('after.highRefund', 'AFTERSALES', s.storeId);
  const bar = D.max(shop.times(t.refund.mult), shop.plus(t.refund.plusPts));
  const high = shop.times(t.refund.highMult);
  const flagged = s.refunds
    .filter((r) => r.orders >= t.refund.minOrders)
    .map((r) => ({ ...r, rate: D(r.refundOrders).div(r.orders) }))
    .filter((r) => r.rate.gte(bar))
    .sort((a, b) => b.rate.comparedTo(a.rate))
    .slice(0, t.listLimit);
  if (flagged.length === 0) return ok('after.highRefund', 'AFTERSALES', s.storeId);
  const f = new FactList();
  const shopKey = f.add('pct', shop.toFixed(8), '店铺退款率', storeRef(s));
  const refs = flagged.map((r) => productRef(s, r));
  const parts = flagged.map((r, i) => {
    const rate = f.add('pct', r.rate.toFixed(8), '退款率', refs[i]);
    f.add('count', r.orders, '订单数', refs[i]);
    return `${r.name} 退款率 ${rate}`;
  });
  const severity = flagged.some((r) => r.rate.gte(high)) ? 'HIGH' : 'MEDIUM';
  return finding({ checkId: 'after.highRefund', category: 'AFTERSALES', storeId: s.storeId, severity, subjects: refs, facts: f, template: `${parts.join('；')}，明显高于店铺 ${shopKey}` });
}

/** after.trend：店铺退款率较对比期上升 ≥ 3 个百分点 → MEDIUM */
export function refundTrend(s: StoreCheckInput, t: Thresholds): DraftFinding {
  const cur = shopRate(s.refunds);
  const cmp = s.refundCompare ? shopRate([s.refundCompare]) : null;
  if (cur === null || cmp === null || cur.minus(cmp).lt(t.refundTrendPts)) return ok('after.trend', 'AFTERSALES', s.storeId);
  const f = new FactList();
  const a = f.add('pct', cur.toFixed(8), '本期退款率', storeRef(s));
  const b = f.add('pct', cmp.toFixed(8), '上期退款率', storeRef(s));
  return finding({ checkId: 'after.trend', category: 'AFTERSALES', storeId: s.storeId, severity: 'MEDIUM', subjects: [storeRef(s)], facts: f, template: `${s.storeName} 退款率 ${a}，上期 ${b}` });
}
