import type { PushType } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import type { PushDeps } from '../deps.js';

/**
 * 统一的推送入口（007 T032、research R11）：先写 PushMessage 再入队。
 * - 没有配置 Webhook，或对应开关关闭 → 不创建消息，直接返回 null
 * - 同一 (tenantId, dedupeKey) 只会有一条：INSERT … ON CONFLICT DO NOTHING，只有真正插入时才入队
 */
export type PushSwitch = 'report' | 'daily' | 'weeklyAuto' | 'notice';

export async function enqueuePush(
  deps: Pick<PushDeps, 'db' | 'queue'>,
  scope: TenantScope,
  m: { type: PushType; dedupeKey: string; refId?: string | null; content: string; switch: PushSwitch },
): Promise<string | null> {
  const c = await deps.db.pushConfig.findFirst({ where: { tenantId: scope.tenantId } });
  if (!c) return null;
  const on = { report: c.enabledReport, daily: c.enabledDaily, weeklyAuto: c.enabledWeeklyAuto, notice: c.enabledNotice }[m.switch];
  if (!on) return null;
  const r = await deps.db.pushMessage.createMany({
    data: [{ tenantId: scope.tenantId, type: m.type, dedupeKey: m.dedupeKey, refId: m.refId ?? null, content: m.content }],
    skipDuplicates: true,
  });
  if (r.count === 0) return null;
  const msg = await deps.db.pushMessage.findFirst({ where: { tenantId: scope.tenantId, dedupeKey: m.dedupeKey }, select: { id: true } });
  if (!msg) return null;
  await deps.queue.add('push.send', { tenantId: scope.tenantId, messageId: msg.id }, { jobId: `push|${msg.id}|1` });
  return msg.id;
}
