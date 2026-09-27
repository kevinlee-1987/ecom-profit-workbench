import { resolveRequestUser } from '@pdd-profit/server/auth/request-auth.js';
import { openDashboard, type DashboardContext } from '@pdd-profit/server/dashboard/access.js';
import type { DashboardView } from '@pdd-profit/server/dashboard/types.js';
import { HttpError } from '@pdd-profit/server/shared/http-error.js';
import { cookies } from 'next/headers.js';
import { redirect } from 'next/navigation.js';
import { profitDeps } from '../deps.js';
import { requestAuthDeps } from '../route-context.js';
import { PREF_COOKIE, readPrefs } from './prefs.js';

/**
 * Server Component 用的看板上下文（006 T019）：与 Route Handler 走同一条鉴权和查询路径。
 * 未登录 → 跳转登录；店铺不存在或无权查看 → { state: 'notFound' }；其他已知错误 → { state: 'error' }。
 * URL 没带筛选参数时用 Cookie 中的上次选择补全。
 */
export type SearchParams = Record<string, string | string[] | undefined>;
export type PageContext = { state: 'ok'; ctx: DashboardContext } | { state: 'notFound' } | { state: 'error'; code: string; message: string };

export async function getDashboardContext(view: DashboardView, searchParams: SearchParams, path: string, overrides: Record<string, string> = {}): Promise<PageContext> {
  const jar = await cookies();
  const cookie = jar.getAll().map((c) => `${c.name}=${encodeURIComponent(c.value)}`).join('; ');
  let who;
  try {
    who = await resolveRequestUser(requestAuthDeps(), { authorization: null, cookie });
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) redirect(`/login?next=${encodeURIComponent(path)}`);
    if (e instanceof HttpError) return { state: 'error', code: e.code, message: e.message };
    throw e;
  }
  try {
    const prefs = readPrefs(jar.get(PREF_COOKIE)?.value, who.scope.tenantId);
    const ctx = await openDashboard(profitDeps(), who, { ...searchParams, ...overrides }, { view, prefs });
    return { state: 'ok', ctx };
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return { state: 'notFound' };
    if (e instanceof HttpError) return { state: 'error', code: e.code, message: e.message };
    throw e;
  }
}
