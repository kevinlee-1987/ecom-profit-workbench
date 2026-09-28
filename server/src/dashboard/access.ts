import type { UserContext } from '../auth/session-resolver.js';
import type { ProfitDeps } from '../profit/deps.js';
import type { Db } from '../shared/db.js';
import { HttpError } from '../shared/http-error.js';
import { roleCan } from '../shared/permissions.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import type { VisibleRange } from '../shared/visible-range.js';
import { parseFilter, type FilterContext, type ParsedFilter } from './filter.js';
import { listDashboardStores, type DashboardStore } from './repo/stores.repo.js';
import type { DashboardPrefs, DashboardScope, DashboardView, RunSnapshot } from './types.js';

/**
 * 看板的统一鉴权入口（006 T016、research R3）。身份（会话、租户、角色）由调用方解析好传入（web 的 withUser），这里只做看板自己的检查：
 * 1. 没有 dashboard.read → 403（当前三个角色都有，这是保护性规则）
 * 2. 请求的店铺中任何一个不属于本租户或不是 ACTIVE → 整个请求 404，与店铺不存在时的错误完全相同
 * 3. 套餐可查看范围每次请求都重新读取（不缓存，套餐变更后下一次请求立即生效）
 */
export type DashboardDeps = Pick<ProfitDeps, 'db' | 'stores' | 'visible'>;

export const STORE_NOT_FOUND = () => new HttpError(404, 'NOT_FOUND', '店铺不存在或无权查看');

export async function requireDashboardScope(
  deps: DashboardDeps,
  who: Pick<UserContext, 'scope' | 'userId' | 'role'>,
  requested: 'all' | readonly string[],
  visible?: VisibleRange,
  preloaded?: DashboardStore[],
  platform = 'ALL',
): Promise<DashboardScope> {
  if (!roleCan(who.role, 'dashboard.read')) throw new HttpError(403, 'FORBIDDEN_ROLE', '当前角色没有查看看板的权限');
  const stores = preloaded ?? (await listDashboardStores(deps.db, who.scope));
  const active = new Set(stores.map((s) => s.id));
  if (requested !== 'all' && requested.some((id) => !active.has(id))) throw STORE_NOT_FOUND();
  const v = visible ?? (await deps.visible.get(who.scope));
  return {
    tenantId: who.scope.tenantId,
    userId: who.userId,
    role: who.role,
    stores,
    // 009：平台筛选与店铺取交集；交集为空时返回空的店铺列表，查询结果为空，不报错
    storeIds: (requested === 'all' ? stores.map((s) => s.id) : [...new Set(requested)]).filter((id) => platform === 'ALL' || stores.find((s) => s.id === id)?.platform === platform),
    visibleFrom: v.visibleFrom,
    visibleDays: v.visibleDays,
    canWrite: { cost: roleCan(who.role, 'cost.write'), sellerFee: roleCan(who.role, 'sellerFee.write'), plan: roleCan(who.role, 'store.syncSelection') },
  };
}

/** 一次读取所选店铺的生效 run（006 T015、research R4）；没有利润结果的店铺 activeRunId = null（页面按首次同步处理） */
export async function loadDashboardSnapshot(db: Db, scope: TenantScope, storeIds: readonly string[]): Promise<RunSnapshot> {
  if (storeIds.length === 0) return {};
  const states = await db.storeProfitState.findMany({ where: { tenantId: scope.tenantId, storeId: { in: [...storeIds] } }, select: { storeId: true, activeRunId: true, rebuildingRunId: true } });
  const byId = new Map(states.map((s) => [s.storeId, s]));
  return Object.fromEntries(storeIds.map((id) => [id, { activeRunId: byId.get(id)?.activeRunId ?? null, rebuilding: (byId.get(id)?.rebuildingRunId ?? null) !== null }]));
}

export interface DashboardContext extends ParsedFilter {
  scope: DashboardScope;
  tenantScope: TenantScope;
  runs: RunSnapshot;
  visible: VisibleRange;
  now: Date;
}

/** 看板请求的完整准备：套餐范围 → 筛选条件 → 店铺鉴权 → RunSnapshot。Route Handler 和页面都走这里 */
export async function openDashboard(
  deps: DashboardDeps,
  who: Pick<UserContext, 'scope' | 'userId' | 'role'>,
  params: URLSearchParams | Record<string, string | string[] | undefined>,
  opts: { view: DashboardView; prefs?: DashboardPrefs; now?: Date },
): Promise<DashboardContext> {
  const now = opts.now ?? new Date();
  const [visible, stores] = await Promise.all([deps.visible.get(who.scope), listDashboardStores(deps.db, who.scope)]);
  // 上次选择（Cookie）中已不属于本租户的店铺直接去掉（不报 404）；都不在了就回退为全部店铺
  const active = new Set(stores.map((s) => s.id));
  const prefs = opts.prefs && Array.isArray(opts.prefs.stores) ? { ...opts.prefs, stores: opts.prefs.stores.filter((id) => active.has(id)) } : opts.prefs;
  if (prefs && Array.isArray(prefs.stores) && prefs.stores.length === 0) prefs.stores = 'all';
  const fctx: FilterContext = { view: opts.view, visibleFrom: visible.visibleFrom, visibleDays: visible.visibleDays, now, ...(prefs ? { prefs } : {}) };
  const parsed = parseFilter(params, fctx);
  const scope = await requireDashboardScope(deps, who, parsed.filter.stores, visible, stores, parsed.filter.platform);
  const runs = await loadDashboardSnapshot(deps.db, who.scope, scope.storeIds);
  return { ...parsed, scope, tenantScope: who.scope, runs, visible, now };
}

/**
 * 系统场景（worker 中没有会话，007 的体检和每日摘要）的看板范围（006 T067、research R3）：
 * 只含本租户 ACTIVE 店铺；传入的店铺中有不属于或非 ACTIVE 的一律 404；可查看范围照常按套餐计算；canWrite 全为 false。
 * **不能从任何 Route Handler 调用**（web/tests/readonly.test.ts 扫描确认）。
 */
export async function systemDashboardScope(deps: DashboardDeps, tenantId: string, storeIds?: readonly string[]): Promise<DashboardScope> {
  const s = await requireDashboardScope(deps, { scope: { tenantId }, userId: 'system', role: 'VIEWER' }, storeIds ?? 'all');
  return { ...s, canWrite: { cost: false, sellerFee: false, plan: false } };
}

/**
 * 系统场景的看板上下文（worker 中的每日摘要、体检取数）：范围来自 systemDashboardScope，筛选条件按传入参数解析，
 * 一次读取 RunSnapshot。不能从 Route Handler 调用。
 */
export async function openSystemDashboard(
  deps: DashboardDeps,
  tenantId: string,
  params: Record<string, string>,
  opts: { view: DashboardView; storeIds?: readonly string[]; now?: Date },
): Promise<DashboardContext> {
  const now = opts.now ?? new Date();
  const scope = await systemDashboardScope(deps, tenantId, opts.storeIds);
  const visible = { visibleFrom: scope.visibleFrom, visibleDays: scope.visibleDays };
  const parsed = parseFilter(params, { view: opts.view, visibleFrom: visible.visibleFrom, visibleDays: visible.visibleDays, now });
  const tenantScope = { tenantId };
  return { ...parsed, scope, tenantScope, runs: await loadDashboardSnapshot(deps.db, tenantScope, scope.storeIds), visible, now };
}

/** 本次请求中正在重算的店铺 */
export const rebuildingStoreIds = (runs: RunSnapshot) => Object.entries(runs).filter(([, r]) => r.rebuilding).map(([id]) => id);

/** 查询服务需要的公共参数 */
export const queryOpts = (ctx: DashboardContext) => ({ runs: ctx.runs, visible: ctx.visible });
