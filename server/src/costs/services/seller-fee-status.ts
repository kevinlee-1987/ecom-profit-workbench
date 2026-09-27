import type { Db, Tx } from '../../shared/db.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { dateOf, todayShanghai } from '../core/dates.js';

/**
 * 店铺的面单、包材是否已设置（004 T049，006 research R6）：有一条今天已生效的店铺默认行即为已设置。
 * 与 GET /api/seller-fee 的 configured、005 resolveSellerFee 的 configured 判断一致。
 */
export async function isSellerFeeConfigured(db: Db | Tx, scope: TenantScope, storeId: string, now: Date = new Date()): Promise<boolean> {
  const n = await db.sellerFeeConfig.count({
    where: { tenantId: scope.tenantId, storeId, productId: null, effectiveFrom: { lte: dateOf(todayShanghai(now)) } },
  });
  return n > 0;
}

/** 供 006 看板提示区使用的只读函数 */
export async function getSellerFeeStatus(deps: { db: Db }, scope: TenantScope, storeId: string, now: Date = new Date()): Promise<{ configured: boolean }> {
  return { configured: await isSellerFeeConfigured(deps.db, scope, storeId, now) };
}
