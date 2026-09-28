import {
  DATE_BASES,
  DATE_PRESETS,
  GRANULARITIES,
  WINDOWS,
  type DashboardFilter,
  type DashboardPrefs,
  type DashboardView,
  type DatePreset,
  type WindowDays,
} from './types.js';
import { isPlatform } from '../platforms/index.js';

/**
 * 看板筛选条件（006 T006，data-model C2、D）：URL 参数 → 上次选择（Cookie）→ 默认值。
 * 日期一律按北京时间；from 早于套餐可查看的最早日期时截取（clampedFrom）。
 * 非法参数回退默认值，同时记在 errors 中：Route Handler 返回 400，页面忽略（仍用回退值渲染）。
 */
type Params = URLSearchParams | Record<string, string | string[] | undefined>;

export interface FilterContext {
  view: DashboardView;
  visibleFrom: string | null;
  visibleDays: number | null;
  prefs?: DashboardPrefs;
  now?: Date;
}

export interface ParsedFilter {
  filter: DashboardFilter;
  clampedFrom: boolean;
  errors: string[];
}

/** 各视图允许的排序字段，第一个是默认值 */
export const SORTS: Record<DashboardView, { fields: readonly string[]; order: 'asc' | 'desc' }> = {
  breakeven: { fields: ['estimatedLoss', 'lossPer100'], order: 'desc' },
  overview: { fields: ['bucket'], order: 'asc' },
  products: { fields: ['combinedProfit', 'margin', 'income'], order: 'desc' },
  stores: { fields: ['combinedProfit', 'income', 'margin', 'lossPlanCount'], order: 'desc' },
  funnel: { fields: ['visitors', 'payConv', 'combinedProfit', 'margin'], order: 'desc' },
  alerts: { fields: ['none'], order: 'asc' },
  detail: { fields: ['none'], order: 'desc' },
};

export const MAX_RANGE_DAYS = 366;
const DAY = 86_400_000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** 北京时间的今天 */
export function beijingToday(now: Date): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const isDate = (s: string | undefined): s is string => !!s && YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** 预设 → 日期范围（含两端） */
export function presetRange(preset: Exclude<DatePreset, 'custom'>, now: Date): { from: string; to: string } {
  const today = beijingToday(now);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'last7':
      return { from: addDays(today, -6), to: today };
    case 'last30':
      return { from: addDays(today, -29), to: today };
    case 'thisMonth':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'lastMonth': {
      const firstThis = `${today.slice(0, 7)}-01`;
      const lastPrev = addDays(firstThis, -1);
      return { from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev };
    }
  }
}

function get(p: Params, key: string): string | undefined {
  if (p instanceof URLSearchParams) return p.get(key) ?? undefined;
  const v = p[key];
  return Array.isArray(v) ? v[0] : v;
}

function oneOf<T extends string | number>(list: readonly T[], raw: string | undefined, parse: (s: string) => T = (s) => s as T): T | undefined {
  if (raw === undefined || raw === '') return undefined;
  const v = parse(raw);
  return list.includes(v) ? v : undefined;
}

export function parseStores(raw: string | undefined): 'all' | string[] | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'all') return 'all';
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  return ids.length > 0 ? ids.slice(0, 50) : undefined;
}

export function parseFilter(params: Params, ctx: FilterContext): ParsedFilter {
  const now = ctx.now ?? new Date();
  const prefs = ctx.prefs ?? {};
  const errors: string[] = [];
  const bad = (key: string, raw: string | undefined) => {
    if (raw !== undefined && raw !== '') errors.push(`${key} 参数不正确`);
  };

  const stores = parseStores(get(params, 'stores')) ?? prefs.stores ?? 'all';
  // 平台（009）：ALL 或平台注册表中的平台；与店铺取交集在鉴权时完成
  const rawPlatform = get(params, 'platform');
  let platform = rawPlatform === undefined || rawPlatform === '' ? (prefs.platform ?? 'ALL') : rawPlatform;
  if (platform !== 'ALL' && !isPlatform(platform)) {
    if (rawPlatform) errors.push('platform 参数不正确');
    platform = 'ALL';
  }

  // 日期：显式的 from/to（custom）优先，其次预设，再次上次选择的预设
  const rawPreset = get(params, 'preset');
  const rawFrom = get(params, 'from');
  const rawTo = get(params, 'to');
  let preset: DatePreset = oneOf(DATE_PRESETS, rawPreset) ?? (rawFrom || rawTo ? 'custom' : (prefs.preset ?? 'last7'));
  if (rawPreset && !oneOf(DATE_PRESETS, rawPreset)) bad('preset', rawPreset);
  let from: string;
  let to: string;
  if (preset === 'custom') {
    if (isDate(rawFrom) && isDate(rawTo) && rawFrom <= rawTo && daysBetween(rawFrom, rawTo) < MAX_RANGE_DAYS) {
      from = rawFrom;
      to = rawTo;
    } else {
      errors.push(`日期范围不正确：需要 from ≤ to，且最长 ${MAX_RANGE_DAYS} 天`);
      preset = 'last7';
      ({ from, to } = presetRange('last7', now));
    }
  } else ({ from, to } = presetRange(preset, now));

  const rawGranularity = get(params, 'granularity');
  const granularity = oneOf(GRANULARITIES, rawGranularity) ?? prefs.granularity ?? 'day';
  if (!oneOf(GRANULARITIES, rawGranularity)) bad('granularity', rawGranularity);

  const rawBasis = get(params, 'basis');
  const basis = oneOf(DATE_BASES, rawBasis) ?? prefs.basis ?? 'ORDER_DATE';
  if (!oneOf(DATE_BASES, rawBasis)) bad('basis', rawBasis);

  // 统计期：必须 ≤ 套餐可查看的天数（不限时任意）
  const allowed = (w: WindowDays) => ctx.visibleDays === null || w <= ctx.visibleDays;
  const rawWindow = get(params, 'window');
  const parsedWindow = oneOf<WindowDays>(WINDOWS, rawWindow, (s) => Number(s) as WindowDays);
  let window: WindowDays = 7;
  if (parsedWindow !== undefined && allowed(parsedWindow)) window = parsedWindow;
  else if (parsedWindow !== undefined) errors.push(`当前套餐可查看最近 ${ctx.visibleDays ?? ''} 天，统计期不能超过 ${ctx.visibleDays ?? ''} 天`);
  else {
    bad('window', rawWindow);
    if (prefs.window !== undefined && allowed(prefs.window)) window = prefs.window;
  }
  if (!allowed(window)) window = WINDOWS.filter(allowed).at(-1) ?? 1;

  const sorts = SORTS[ctx.view];
  const rawSort = get(params, 'sort');
  const sort = oneOf(sorts.fields, rawSort) ?? (sorts.fields[0] as string);
  if (!oneOf(sorts.fields, rawSort)) bad('sort', rawSort);
  const rawOrder = get(params, 'order');
  const order = oneOf(['asc', 'desc'] as const, rawOrder) ?? sorts.order;
  if (!oneOf(['asc', 'desc'] as const, rawOrder)) bad('order', rawOrder);

  const int = (key: string, def: number, max: number) => {
    const raw = get(params, key);
    if (raw === undefined || raw === '') return def;
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > max) {
      errors.push(`${key} 参数不正确`);
      return def;
    }
    return n;
  };
  const page = int('page', 1, 100_000);
  const pageSize = int('pageSize', 50, 200);
  const q = get(params, 'q')?.trim().slice(0, 100) || null;

  let clampedFrom = false;
  if (ctx.visibleFrom && from < ctx.visibleFrom) {
    from = ctx.visibleFrom;
    clampedFrom = true;
    if (to < from) to = from;
  }
  return { filter: { stores, platform, preset, from, to, granularity, basis, window, sort, order, page, pageSize, q }, clampedFrom, errors };
}

/** 筛选条件 → URL 参数（筛选栏、导出按钮、页面之间的链接用） */
export function filterToParams(f: Pick<DashboardFilter, 'stores' | 'preset' | 'from' | 'to'> & Partial<DashboardFilter>): URLSearchParams {
  const p = new URLSearchParams();
  p.set('stores', f.stores === 'all' ? 'all' : f.stores.join(','));
  if (f.platform && f.platform !== 'ALL') p.set('platform', f.platform);
  if (f.preset === 'custom') {
    p.set('from', f.from);
    p.set('to', f.to);
  } else p.set('preset', f.preset);
  if (f.granularity) p.set('granularity', f.granularity);
  if (f.basis) p.set('basis', f.basis);
  if (f.window) p.set('window', String(f.window));
  return p;
}
