import { D } from '../../shared/decimal.js';
import type { Thresholds } from '../thresholds.js';
import type { StoreCheckInput } from '../types.js';
import { FactList, finding, insufficient, median, ok, type DraftFinding } from './facts.js';
import { productRef, storeRef } from './refs.js';

/** 转化类清单（contracts/checks.md 第 3 节） */
const NO_DATA = (s: StoreCheckInput) => `${s.storeName} 商品数据未同步，未检查转化`;

function storeConv(rows: Array<{ visitors: number; paidBuyers: number }>) {
  const v = rows.reduce((a, r) => a + r.visitors, 0);
  const p = rows.reduce((a, r) => a + r.paidBuyers, 0);
  return v === 0 ? null : D(p).div(v);
}

/** conv.lowPayConv：访客 ≥ max(100, 中位数) 且支付转化率 < 店铺的 0.5 倍 → MEDIUM；最多列 5 个（按访客） */
export function lowPayConv(s: StoreCheckInput, t: Thresholds): DraftFinding {
  if (s.funnel === null) return insufficient('conv.lowPayConv', 'CONVERSION', s.storeId, NO_DATA(s));
  const shop = storeConv(s.funnel);
  if (shop === null || shop.isZero()) return ok('conv.lowPayConv', 'CONVERSION', s.storeId);
  const minVisitors = Math.max(t.lowPayConv.minVisitors, median(s.funnel.map((r) => r.visitors)));
  const bar = shop.times(t.lowPayConv.ratio);
  const low = s.funnel
    .filter((r) => r.visitors >= minVisitors && D(r.paidBuyers).div(r.visitors).lt(bar))
    .sort((a, b) => b.visitors - a.visitors)
    .slice(0, t.listLimit);
  if (low.length === 0) return ok('conv.lowPayConv', 'CONVERSION', s.storeId);
  const f = new FactList();
  const shopKey = f.add('pct', shop.toFixed(8), '店铺支付转化率', storeRef(s));
  const refs = low.map((r) => productRef(s, r));
  const parts = low.map((r, i) => {
    const v = f.add('count', r.visitors, '访客', refs[i]);
    const c = f.add('pct', D(r.paidBuyers).div(r.visitors).toFixed(8), '支付转化率', refs[i]);
    return `${r.name} 访客 ${v}，支付转化率 ${c}`;
  });
  return finding({ checkId: 'conv.lowPayConv', category: 'CONVERSION', storeId: s.storeId, severity: 'MEDIUM', subjects: refs, facts: f, template: `${parts.join('；')}，只有店铺平均 ${shopKey} 的一半不到` });
}

/** conv.trend：店铺支付转化率较对比期相对下降 ≥ 20% → MEDIUM */
export function convTrend(s: StoreCheckInput, t: Thresholds): DraftFinding {
  if (s.funnel === null || s.funnelCompare === null) return ok('conv.trend', 'CONVERSION', s.storeId);
  const cur = storeConv(s.funnel);
  const cmp = storeConv([s.funnelCompare]);
  if (cur === null || cmp === null || cmp.isZero()) return ok('conv.trend', 'CONVERSION', s.storeId);
  if (cmp.minus(cur).div(cmp).lt(t.convTrendDrop)) return ok('conv.trend', 'CONVERSION', s.storeId);
  const f = new FactList();
  const a = f.add('pct', cur.toFixed(8), '本期支付转化率', storeRef(s));
  const b = f.add('pct', cmp.toFixed(8), '上期支付转化率', storeRef(s));
  return finding({ checkId: 'conv.trend', category: 'CONVERSION', storeId: s.storeId, severity: 'MEDIUM', subjects: [storeRef(s)], facts: f, template: `${s.storeName} 支付转化率 ${a}，上期 ${b}` });
}
