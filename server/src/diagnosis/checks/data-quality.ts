import { D } from '../../shared/decimal.js';
import type { Thresholds } from '../thresholds.js';
import type { StoreCheckInput } from '../types.js';
import { FactList, finding, ok, type DraftFinding } from './facts.js';
import { storeRef } from './refs.js';

/** 数据质量类清单（contracts/checks.md 第 5 节） */
const bj = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') : '');

/** data.syncStale：同步超时（006 evaluateAlerts 的结果）→ HIGH */
export function syncStale(s: StoreCheckInput): DraftFinding {
  if (s.syncStale.length === 0) return ok('data.syncStale', 'DATA_QUALITY', s.storeId);
  const f = new FactList();
  const parts = s.syncStale.map((k) => `${k.kindLabel}（上次成功 ${f.add('date', bj(k.lastSuccessAt), `${k.kindLabel}上次成功时间`, storeRef(s))}）`);
  return finding({ checkId: 'data.syncStale', category: 'DATA_QUALITY', storeId: s.storeId, severity: 'HIGH', subjects: [storeRef(s)], facts: f, template: `${s.storeName} 的${parts.join('、')}超过 24 小时未同步，结论可能不完整` });
}

/** data.variance：费用项预估与实际差额 ≥ 50 元且 ≥ 预估的 10% → MEDIUM；≥ 30% → HIGH（只看已结算订单） */
export function variance(s: StoreCheckInput, t: Thresholds): DraftFinding {
  const rows = s.variance
    .map((v) => {
      const diff = D(v.actual).minus(v.estimated);
      const base = D(v.estimated).abs();
      return { ...v, diff, share: base.isZero() ? null : diff.abs().div(base) };
    })
    .filter((v) => v.diff.abs().gte(t.variance.minAmount) && (v.share === null || v.share.gte(t.variance.medium)))
    .sort((a, b) => b.diff.abs().comparedTo(a.diff.abs()))
    .slice(0, t.listLimit);
  if (rows.length === 0) return ok('data.variance', 'DATA_QUALITY', s.storeId);
  const f = new FactList();
  const parts = rows.map((v) => {
    const e = f.add('money', D(v.estimated).toFixed(4), `${v.label}预估`, storeRef(s));
    const a = f.add('money', D(v.actual).toFixed(4), `${v.label}实际`, storeRef(s));
    const d = f.add('money', v.diff.toFixed(4), `${v.label}差额`, storeRef(s));
    return `${v.label} 预估 ${e}、实际 ${a}，相差 ${d}`;
  });
  const severity = rows.some((v) => v.share === null || v.share.gte(t.variance.high)) ? 'HIGH' : 'MEDIUM';
  return finding({ checkId: 'data.variance', category: 'DATA_QUALITY', storeId: s.storeId, severity, subjects: [storeRef(s)], facts: f, template: `${s.storeName}：${parts.join('；')}，费率设置可能需要调整` });
}

/** data.rebuilding：有店铺正在重算 → LOW；多店合并为一条（storeId 只在只涉及一家店时有值） */
export function rebuilding(stores: readonly StoreCheckInput[]): DraftFinding {
  const hit = stores.filter((s) => s.rebuilding);
  if (hit.length === 0) return ok('data.rebuilding', 'DATA_QUALITY', stores.length === 1 ? (stores[0]?.storeId ?? null) : null);
  const f = new FactList();
  const n = f.add('count', hit.length, '正在重算的店铺数');
  return finding({ checkId: 'data.rebuilding', category: 'DATA_QUALITY', storeId: hit.length === 1 ? (hit[0]?.storeId ?? null) : null, severity: 'LOW', subjects: hit.map(storeRef), facts: f, template: `${n} 家店（${hit.map((s) => s.storeName).join('、')}）正在重算，结果可能变化` });
}
