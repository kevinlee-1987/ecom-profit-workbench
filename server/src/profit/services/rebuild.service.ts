import { z } from 'zod';
import { HttpError, notFoundError } from '../../shared/http-error.js';
import { writeEvent } from '../../shared/outbox.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { ProfitDeps } from '../deps.js';
import { getRunState } from '../repo/order-profit.repo.js';

const body = z
  .object({
    storeId: z.string().min(1).max(64),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reason: z.string().trim().min(1).max(200),
  })
  .strict();

/**
 * 卖家发起全量重建（005 T073）：先校验配额（超额 429 QUOTA_EXCEEDED），已有重建在跑时 409 REBUILD_IN_PROGRESS，
 * 然后经 outbox 发出 rebuild.requested。运营方的重新解析（reason 以 reparse: 开头）由 003 直接发事件，不经过这里、不计配额。
 */
export async function requestRebuild(deps: Pick<ProfitDeps, 'db' | 'stores' | 'quota'>, actor: { scope: TenantScope; userId: string }, raw: unknown): Promise<{ accepted: true }> {
  const p = body.safeParse(raw);
  if (!p.success) throw new HttpError(400, 'VALIDATION', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  const b = p.data;
  if (b.reason.startsWith('reparse:')) throw new HttpError(400, 'VALIDATION', 'reason 不能以 reparse: 开头');
  if (!(await deps.stores.getBinding(actor.scope, b.storeId))) throw notFoundError('店铺');
  const state = await getRunState(deps.db, actor.scope, b.storeId);
  if (state?.rebuildingRunId) throw new HttpError(409, 'REBUILD_IN_PROGRESS', '这家店铺正在重算，请等完成后再试');
  const quota = await deps.quota.checkRebuild(actor.scope, b.storeId);
  if (!quota.ok) throw new HttpError(429, 'QUOTA_EXCEEDED', '重算次数超出套餐额度', { retryAfterSec: quota.retryAfterSec });
  await deps.db.$transaction((tx) =>
    writeEvent(tx, actor.scope, 'rebuild.requested', {
      storeId: b.storeId,
      reason: `seller:${actor.userId}:${b.reason}`,
      ...(b.from ? { dateFrom: b.from } : {}),
      ...(b.to ? { dateTo: b.to } : {}),
    }),
  );
  return { accepted: true };
}
