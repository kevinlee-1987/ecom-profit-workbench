import { openSystemDashboard, type DashboardDeps } from '../../dashboard/access.js';
import { addDays, beijingToday } from '../../dashboard/filter.js';
import { collectAlerts } from '../../dashboard/services/alerts.service.js';
import { getBreakevenView } from '../../dashboard/services/breakeven-view.js';
import { getOverviewView } from '../../dashboard/services/overview-view.js';
import { getStoresOverview } from '../../dashboard/services/stores-overview.js';
import { alert } from '../../shared/alert.js';
import { D } from '../../shared/decimal.js';
import { log } from '../../shared/log.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { pushNow, type PushDeps } from '../deps.js';
import { enqueuePush } from '../services/enqueue.service.js';
import { dailyMessage } from '../templates/index.js';

/**
 * 每日摘要（007 T039）：每天 9:00（北京时间）为开启了「每日摘要」的租户推送昨日经营摘要。
 * 数字来自 006 的 overview、breakeven（window = 1，即昨天一整天）、alerts，范围为全部 ACTIVE 店铺；
 * 今天的实时推广花费不计入。同一租户同一天只推一条（dedupeKey daily:{tenantId}:{date}）；单个租户失败只告警。
 */
const KIND: Record<string, string> = { ORDER: '订单', BILL: '资金', PROMO: '推广', PRODUCT: '商品' };

export async function buildDailyContent(deps: DashboardDeps & Pick<PushDeps, 'appBaseUrl'>, tenantId: string, now: Date): Promise<{ date: string; content: string } | null> {
  const date = addDays(beijingToday(now), -1);
  const ctx = await openSystemDashboard(deps, tenantId, { from: date, to: date, window: '1' }, { view: 'overview', now });
  if (ctx.scope.storeIds.length === 0) return null;
  const [ov, be, alerts] = await Promise.all([getOverviewView(deps, ctx), getBreakevenView(deps, ctx), collectAlerts(deps, ctx)]);
  const stores = ctx.scope.storeIds.length > 1 ? (await getStoresOverview(deps, ctx)).rows : [];
  const stale = alerts.stores.flatMap((s) => s.syncStale.map((k) => `${s.storeName} 的${KIND[k.kind] ?? k.kind}数据超过 24 小时未同步`));
  const todos = [
    ...(stale.length ? ['数据同步超时'] : []),
    ...(alerts.costCoverage.belowThreshold ? ['成本覆盖率不足，缺成本的订单未计入利润'] : []),
    ...(alerts.stores.some((s) => s.sellerFeeMissing) ? ['面单、包材未设置'] : []),
  ];
  const content = dailyMessage({
    date,
    incomplete: stale.length ? stale.join('；') : null,
    income: ov.totals.income,
    combinedProfit: ov.totals.combinedProfit,
    margin: ov.totals.margin,
    lossPlanCount: be.lossPlans.length,
    estimatedLoss: be.lossPlans.reduce((a, p) => a.plus(p.estimatedLoss ?? 0), D(0)).toFixed(4),
    todos,
    stores: stores.map((s) => ({ name: s.storeName, income: s.income, combinedProfit: s.combinedProfit })),
    url: `${deps.appBaseUrl}/dashboard/overview?preset=yesterday`,
  });
  return { date, content };
}

/** 扇出：只查询开启了「每日摘要」的租户（系统级扫描，只取 tenantId） */
export async function dailyFanout(deps: DashboardDeps & Pick<PushDeps, 'db' | 'redis' | 'queue' | 'appBaseUrl' | 'clock'>, opts: { tenantIds?: string[] } = {}): Promise<number> {
  const now = pushNow(deps);
  // tenantIds 只供测试限定范围
  const only = opts.tenantIds ?? null;
  const tenants = await deps.db.$queryRaw<Array<{ tenantId: string }>>`SELECT "tenantId" FROM "PushConfig" WHERE "enabledDaily" = true AND (${only}::text[] IS NULL OR "tenantId" = ANY(${only}::text[]))`;
  let n = 0;
  for (const { tenantId } of tenants) {
    try {
      const built = await buildDailyContent(deps, tenantId, now);
      if (!built) continue;
      if (await enqueuePush(deps, tenantScope(tenantId), { type: 'DAILY', dedupeKey: `daily:${tenantId}:${built.date}`, content: built.content, switch: 'daily' })) n++;
    } catch (e) {
      await alert(deps.redis, { code: 'PUSH_DAILY_FAILED', tenantId, details: { error: e instanceof Error ? e.name : 'unknown' } });
      log('warn', 'push.daily-failed', { tenantId, error: e instanceof Error ? e.message : 'unknown' });
    }
  }
  return n;
}
