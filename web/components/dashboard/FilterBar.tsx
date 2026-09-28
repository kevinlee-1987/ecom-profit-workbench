'use client';

import { filterToParams } from '@pdd-profit/server/dashboard/filter.js';
import type { DashboardFilter, DashboardPrefs } from '@pdd-profit/server/dashboard/types.js';
import { useState } from 'react';
import { mergePrefs, PREF_COOKIE, prefCookieAttrs } from '../../lib/dashboard/prefs.js';

/**
 * 看板筛选栏（006 T021、contracts/pages.md 第 2 节）：店铺（全部 / 多选）、日期预设与自定义、按页面显示粒度 / 日期口径 / 统计期。
 * 009：绑定了不止一个平台的店时显示平台选择（与店铺取交集）；店铺选择器里标出每家店的平台。
 * 修改后更新 URL（刷新、分享链接都能还原），并把选择写入 Cookie dash_pref（同一浏览器按租户记住）。
 */
export interface FilterBarProps {
  tenantId: string;
  /** platformName：平台名（拼多多、淘宝）；platformLabel：店铺的显示名（拼多多、淘宝、天猫） */
  stores: Array<{ id: string; name: string; platform: string; platformName: string; platformLabel: string }>;
  filter: Pick<DashboardFilter, 'stores' | 'platform' | 'preset' | 'from' | 'to' | 'granularity' | 'basis' | 'window' | 'sort' | 'order' | 'q'>;
  show: { granularity?: boolean; basis?: boolean; window?: boolean; dates?: boolean };
  /** 超出套餐的统计期置灰 */
  visibleDays: number | null;
}

const PRESETS: Array<[DashboardFilter['preset'], string]> = [
  ['today', '今天'],
  ['yesterday', '昨天'],
  ['last7', '近 7 天'],
  ['last30', '近 30 天'],
  ['thisMonth', '本月'],
  ['lastMonth', '上月'],
  ['custom', '自定义'],
];
const WINDOWS = [1, 7, 14, 30] as const;
const sel = 'rounded border border-gray-300 bg-white px-2 py-1 text-sm';

function readCookie(): string | null {
  const m = new RegExp(`(?:^|; )${PREF_COOKIE}=([^;]*)`).exec(document.cookie);
  return m?.[1] ?? null;
}

export function FilterBar({ tenantId, stores, filter, show, visibleDays }: FilterBarProps) {
  const [f, setF] = useState(filter);
  const [open, setOpen] = useState(false);
  // 窄屏（< 768px）时筛选栏折叠，点「筛选」展开（research R14）
  const [expanded, setExpanded] = useState(false);

  const apply = (next: typeof f) => {
    setF(next);
    const prefs: DashboardPrefs = { stores: next.stores, platform: next.platform, granularity: next.granularity, basis: next.basis, window: next.window, ...(next.preset !== 'custom' ? { preset: next.preset } : {}) };
    document.cookie = `${PREF_COOKIE}=${mergePrefs(readCookie(), tenantId, prefs)}; ${prefCookieAttrs}`;
    const p = filterToParams(next);
    if (next.sort) p.set('sort', next.sort);
    if (next.order) p.set('order', next.order);
    if (next.q) p.set('q', next.q);
    window.location.search = p.toString();
  };

  const selected = f.stores === 'all' ? stores.map((s) => s.id) : f.stores;
  const toggleStore = (id: string, on: boolean) => {
    const ids = on ? [...new Set([...selected, id])] : selected.filter((x) => x !== id);
    if (ids.length === 0) return;
    apply({ ...f, stores: ids.length === stores.length ? 'all' : ids });
  };
  // 各平台（按店铺出现的顺序），只有一个平台时不显示平台选择
  const platforms = [...new Map(stores.map((s) => [s.platform, s.platformName])).entries()];
  const storeLabel = f.stores === 'all' ? '全部店铺' : selected.length === 1 ? (stores.find((s) => s.id === selected[0])?.name ?? '1 家店') : `${selected.length} 家店`;

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3 text-sm">
      <button className="flex w-full items-center justify-between md:hidden" onClick={() => setExpanded(!expanded)}>
        <span>
          {storeLabel} · {f.from} 至 {f.to}
        </span>
        <span className="text-blue-700">{expanded ? '收起' : '筛选'}</span>
      </button>
      <div className={`${expanded ? 'mt-2 flex' : 'hidden'} flex-wrap items-center gap-2 md:mt-0 md:flex`}>
        {platforms.length > 1 && (
          <select className={sel} aria-label="平台" value={f.platform} onChange={(e) => apply({ ...f, platform: e.target.value })}>
            <option value="ALL">全部平台</option>
            {platforms.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        )}
        {stores.length > 1 && (
          <div className="relative">
            <button className={sel} onClick={() => setOpen(!open)}>
              {storeLabel} ▾
            </button>
            {open && (
              <div className="absolute z-10 mt-1 w-56 rounded border border-gray-200 bg-white p-2 shadow">
                <button className="mb-1 w-full text-left text-blue-700" onClick={() => apply({ ...f, stores: 'all' })}>
                  全部店铺
                </button>
                {stores.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 py-0.5">
                    <input type="checkbox" checked={selected.includes(s.id)} onChange={(e) => toggleStore(s.id, e.target.checked)} />
                    <span className="truncate">{s.name}</span>
                    {platforms.length > 1 && <span className="shrink-0 rounded bg-gray-100 px-1 text-xs text-gray-600">{s.platformLabel}</span>}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
        {show.dates !== false && (
          <>
            <select className={sel} value={f.preset} onChange={(e) => (e.target.value === 'custom' ? setF({ ...f, preset: 'custom' }) : apply({ ...f, preset: e.target.value as DashboardFilter['preset'] }))}>
              {PRESETS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            {f.preset === 'custom' && (
              <span className="flex items-center gap-1">
                <input type="date" className={sel} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
                <span>至</span>
                <input type="date" className={sel} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
                <button className="rounded bg-gray-900 px-2 py-1 text-white" onClick={() => apply(f)}>
                  确定
                </button>
              </span>
            )}
            {f.preset !== 'custom' && (
              <span className="text-gray-500">
                {f.from} 至 {f.to}
              </span>
            )}
          </>
        )}
        {show.granularity && (
          <select className={sel} value={f.granularity} onChange={(e) => apply({ ...f, granularity: e.target.value as DashboardFilter['granularity'] })}>
            <option value="day">按日</option>
            <option value="week">按周</option>
            <option value="month">按月</option>
          </select>
        )}
        {show.basis && (
          <select className={sel} value={f.basis} onChange={(e) => apply({ ...f, basis: e.target.value as DashboardFilter['basis'] })}>
            <option value="ORDER_DATE">按下单日</option>
            <option value="SETTLEMENT_DATE">按结算日</option>
          </select>
        )}
        {show.window && (
          <span className="flex items-center gap-1">
            <span className="text-gray-500">统计期</span>
            {WINDOWS.map((w) => {
              const disabled = visibleDays !== null && w > visibleDays;
              return (
                <button
                  key={w}
                  disabled={disabled}
                  title={disabled ? `当前套餐可查看最近 ${visibleDays} 天` : undefined}
                  onClick={() => apply({ ...f, window: w })}
                  className={`rounded px-2 py-1 ${f.window === w ? 'bg-gray-900 text-white' : 'bg-gray-100'} disabled:cursor-not-allowed disabled:opacity-40`}
                >
                  {w} 天
                </button>
              );
            })}
          </span>
        )}
      </div>
    </div>
  );
}
