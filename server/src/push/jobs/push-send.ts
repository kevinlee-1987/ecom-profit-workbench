import { z } from 'zod';
import { log } from '../../shared/log.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { pushNow, type PushDeps } from '../deps.js';
import { loadConfig, webhookOf } from '../services/config.service.js';
import { redactSecrets, sendToWebhook } from '../webhook.js';

/**
 * 发送一条推送（007 T033、research R10）：
 * - 每个 Webhook 每分钟最多 20 条：超出时延后到下一分钟（不丢弃，不计入重试次数）；企业微信返回限流同样延后
 * - HTTP 200 但 errcode ≠ 0 视为失败；「Webhook 无效」一类不重试，直接 FAILED 并记到设置页
 * - 其他失败按 30 秒、2 分钟、10 分钟重试，最多 3 次（总共 4 次）
 * - 错误信息都去掉查询串，不出现 Webhook 地址
 */
export const sendPayload = z.object({ tenantId: z.string().min(1), messageId: z.string().min(1) });
export const RATE_PER_MINUTE = 20;
export const BACKOFF_MS = [30_000, 120_000, 600_000] as const;
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;

export type SendOutcome = 'SENT' | 'FAILED' | 'RETRY' | 'DELAYED' | 'SKIPPED';

export async function sendPushMessage(deps: PushDeps, raw: unknown): Promise<SendOutcome> {
  const p = sendPayload.parse(raw);
  const scope = tenantScope(p.tenantId);
  const msg = await deps.db.pushMessage.findFirst({ where: { tenantId: p.tenantId, id: p.messageId } });
  if (!msg || msg.status !== 'PENDING') return 'SKIPPED';
  const config = await loadConfig(deps, scope);
  if (!config) {
    await deps.db.pushMessage.updateMany({ where: { tenantId: p.tenantId, id: msg.id }, data: { status: 'CANCELLED', lastError: 'Webhook 已删除' } });
    return 'SKIPPED';
  }
  const now = pushNow(deps);
  const minute = Math.floor(now.getTime() / 60_000);
  const toNextMinute = (minute + 1) * 60_000 - now.getTime();
  const delay = async () => {
    await deps.queue.add('push.send', p, { jobId: `push|${msg.id}|${msg.attempts + 1}|m${minute + 1}`, delay: toNextMinute });
    return 'DELAYED' as const;
  };

  const rateKey = `push:rate:${config.id}:${minute}`;
  const n = await deps.redis.incr(rateKey);
  if (n === 1) await deps.redis.expire(rateKey, 120);
  if (n > RATE_PER_MINUTE) return delay();

  const r = await sendToWebhook(webhookOf(deps, config), msg.content, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
  if (!r.ok && r.rateLimited) return delay();

  const attempts = msg.attempts + 1;
  if (r.ok) {
    await deps.db.$transaction([
      deps.db.pushMessage.updateMany({ where: { tenantId: p.tenantId, id: msg.id }, data: { status: 'SENT', attempts, sentAt: now, lastError: null } }),
      deps.db.pushConfig.updateMany({ where: { tenantId: p.tenantId }, data: { lastSendAt: now, lastSendOk: true, lastError: null } }),
    ]);
    return 'SENT';
  }
  const error = redactSecrets(r.error);
  const final = !r.retryable || attempts >= MAX_ATTEMPTS;
  await deps.db.$transaction([
    deps.db.pushMessage.updateMany({ where: { tenantId: p.tenantId, id: msg.id }, data: { attempts, lastError: error, ...(final ? { status: 'FAILED' as const } : {}) } }),
    deps.db.pushConfig.updateMany({ where: { tenantId: p.tenantId }, data: { lastSendAt: now, lastSendOk: false, lastError: error } }),
  ]);
  if (final) {
    log('warn', 'push.failed', { tenantId: p.tenantId, messageId: msg.id, attempts, retryable: r.retryable });
    return 'FAILED';
  }
  await deps.queue.add('push.send', p, { jobId: `push|${msg.id}|${attempts + 1}`, delay: BACKOFF_MS[attempts - 1] as number });
  return 'RETRY';
}
