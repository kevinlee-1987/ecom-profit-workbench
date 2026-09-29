import { DATE_BASES, DATE_PRESETS, GRANULARITIES, WINDOWS, type DashboardPrefs } from '@pdd-profit/server/dashboard/types.js';

/**
 * 看板偏好 Cookie `dash_pref`（006 T019、research R8）：按租户分键的 JSON，只保存店铺、平台（009）、日期预设、粒度、日期口径、统计期。
 * SameSite=Lax、Path=/dashboard、1 年；解析失败当作没有偏好。店铺是否仍属于该租户由 openDashboard 再过滤。
 */
export const PREF_COOKIE = 'dash_pref';

type Store = Record<string, DashboardPrefs>;

function parseAll(raw: string | null | undefined): Store {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(decodeURIComponent(raw));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Store) : {};
  } catch {
    return {};
  }
}

/** 只保留合法字段 */
export function sanitizePrefs(v: unknown): DashboardPrefs {
  if (!v || typeof v !== 'object') return {};
  const o = v as Record<string, unknown>;
  const out: DashboardPrefs = {};
  if (o.stores === 'all') out.stores = 'all';
  else if (Array.isArray(o.stores) && o.stores.every((s) => typeof s === 'string') && o.stores.length > 0) out.stores = (o.stores as string[]).slice(0, 50);
  // 平台只校验格式；是不是平台注册表中的平台由 parseFilter 判断，不认识的回退为全部平台
  if (typeof o.platform === 'string' && /^[A-Z]{1,20}$/.test(o.platform)) out.platform = o.platform;
  if (typeof o.preset === 'string' && (DATE_PRESETS as readonly string[]).includes(o.preset) && o.preset !== 'custom') out.preset = o.preset as DashboardPrefs['preset'];
  if (typeof o.granularity === 'string' && (GRANULARITIES as readonly string[]).includes(o.granularity)) out.granularity = o.granularity as DashboardPrefs['granularity'];
  if (typeof o.basis === 'string' && (DATE_BASES as readonly string[]).includes(o.basis)) out.basis = o.basis as DashboardPrefs['basis'];
  if (typeof o.window === 'number' && (WINDOWS as readonly number[]).includes(o.window)) out.window = o.window as DashboardPrefs['window'];
  return out;
}

export function readPrefs(cookieValue: string | null | undefined, tenantId: string): DashboardPrefs {
  return sanitizePrefs(parseAll(cookieValue)[tenantId]);
}

/** 生成新的 Cookie 值（只改当前租户的一项，其他租户的偏好保留） */
export function mergePrefs(cookieValue: string | null | undefined, tenantId: string, prefs: DashboardPrefs): string {
  const all = parseAll(cookieValue);
  all[tenantId] = sanitizePrefs(prefs);
  return encodeURIComponent(JSON.stringify(all));
}

export const prefCookieAttrs = `Path=/dashboard; Max-Age=${365 * 24 * 3600}; SameSite=Lax`;
