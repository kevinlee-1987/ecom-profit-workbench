import { D } from '../shared/decimal.js';
import { REPORT_KINDS, type AlertSet, type DashboardScope, type MissingProduct, type ReportKind } from './types.js';

/**
 * 数据可信度提示的判定（006 T010、research R6）：纯函数，输入各来源的原始值，输出 AlertSet。
 * - 同步超时：同步开启时，任一类报表最后成功早于 24 小时前（恰好 24 小时不算）；从未成功时以绑定时间起算
 * - 已暂停同步：syncEnabled = false，此时不再报同步超时
 * - 首次同步中：绑定不满 24 小时且没有任何一类成功过，此时不报同步超时
 * - 成本覆盖率不足：< 0.95（Decimal 比较）；缺失商品按成交额降序，最多 20 条
 * - 「数据更新于」：所选店铺订单报表最后成功时间中最早的一个；有店铺从未成功时为 null
 */
export const STALE_MS = 24 * 3_600_000;
export const COVERAGE_THRESHOLD = '0.95';
export const MISSING_LIMIT = 20;

export interface AlertInput {
  stores: Array<{
    storeId: string;
    storeName: string;
    syncEnabled: boolean;
    boundAt: Date;
    sync: Array<{ kind: ReportKind; lastSuccessAt: Date | null; lastFailure: unknown }>;
    sellerFeeConfigured: boolean;
    rebuilding: boolean;
  }>;
  costCoverage: string | null;
  missingProducts: MissingProduct[];
  canWrite: DashboardScope['canWrite'];
}

export function evaluateAlerts(input: AlertInput, now: Date): AlertSet {
  const t = now.getTime();
  const stores = input.stores.map((s) => {
    const byKind = new Map(s.sync.map((x) => [x.kind, x]));
    const everSucceeded = s.sync.some((x) => x.lastSuccessAt !== null);
    const firstSyncPending = s.syncEnabled && !everSucceeded && t - s.boundAt.getTime() < STALE_MS;
    const syncStale =
      !s.syncEnabled || firstSyncPending
        ? []
        : REPORT_KINDS.flatMap((kind) => {
            const x = byKind.get(kind);
            const last = x?.lastSuccessAt ?? null;
            const since = (last ?? s.boundAt).getTime();
            return t - since > STALE_MS ? [{ kind, lastSuccessAt: last?.toISOString() ?? null, lastFailure: x?.lastFailure ?? null }] : [];
          });
    return {
      storeId: s.storeId,
      storeName: s.storeName,
      syncStale,
      syncPaused: !s.syncEnabled,
      firstSyncPending,
      sellerFeeMissing: !s.sellerFeeConfigured,
      rebuilding: s.rebuilding,
    };
  });

  const orderTimes = input.stores.map((s) => s.sync.find((x) => x.kind === 'ORDER')?.lastSuccessAt ?? null);
  const dataUpdatedAt =
    orderTimes.length === 0 || orderTimes.some((x) => x === null) ? null : new Date(Math.min(...orderTimes.map((x) => (x as Date).getTime()))).toISOString();

  return {
    dataUpdatedAt,
    stores,
    costCoverage: {
      ratio: input.costCoverage,
      belowThreshold: input.costCoverage !== null && new D(input.costCoverage).lt(COVERAGE_THRESHOLD),
      missingProducts: [...input.missingProducts].sort((a, b) => new D(b.income).comparedTo(a.income)).slice(0, MISSING_LIMIT),
    },
    canWrite: input.canWrite,
  };
}
