import { z } from 'zod';
import type { PushConfig } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { pushNow, type PushDeps } from '../deps.js';
import { TEST_MESSAGE } from '../templates/index.js';
import { maskWebhook, parseWebhookUrl, redactSecrets, sendToWebhook } from '../webhook.js';

/**
 * 推送设置（007 T031、contracts/http-api.md 第 2 节）。Webhook 地址只存密文，任何接口都只返回脱敏地址（SC-006）；
 * 修改带 expectedVersion，不一致返回 409；删除时未发送的消息一并取消。
 */
export interface PushConfigView {
  configured: boolean;
  webhookMasked: string | null;
  enabled: { report: boolean; daily: boolean; weeklyAuto: boolean; notice: boolean };
  lastTest: { at: string; ok: boolean } | null;
  lastSend: { at: string; ok: boolean; error: string | null } | null;
  version: number;
}

const DEFAULT_ENABLED = { report: true, daily: true, weeklyAuto: true, notice: true };

export function viewOf(c: PushConfig | null): PushConfigView {
  if (!c) return { configured: false, webhookMasked: null, enabled: DEFAULT_ENABLED, lastTest: null, lastSend: null, version: 0 };
  return {
    configured: true,
    webhookMasked: c.webhookMasked,
    enabled: { report: c.enabledReport, daily: c.enabledDaily, weeklyAuto: c.enabledWeeklyAuto, notice: c.enabledNotice },
    lastTest: c.lastTestAt ? { at: c.lastTestAt.toISOString(), ok: c.lastTestOk ?? false } : null,
    lastSend: c.lastSendAt ? { at: c.lastSendAt.toISOString(), ok: c.lastSendOk ?? false, error: c.lastError } : null,
    version: c.version,
  };
}

export const loadConfig = (deps: Pick<PushDeps, 'db'>, scope: TenantScope) => deps.db.pushConfig.findFirst({ where: { tenantId: scope.tenantId } });

export async function getConfig(deps: Pick<PushDeps, 'db'>, scope: TenantScope): Promise<PushConfigView> {
  return viewOf(await loadConfig(deps, scope));
}

const saveBody = z.object({
  webhookUrl: z.string().max(300).optional(),
  enabled: z.object({ report: z.boolean(), daily: z.boolean(), weeklyAuto: z.boolean(), notice: z.boolean() }).partial().optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

export async function saveConfig(deps: Pick<PushDeps, 'db' | 'box'>, scope: TenantScope, userId: string, body: unknown): Promise<PushConfigView> {
  const p = saveBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '参数不正确');
  const hook = p.data.webhookUrl === undefined ? null : parseWebhookUrl(p.data.webhookUrl);
  if (p.data.webhookUrl !== undefined && !hook) throw new HttpError(400, 'VALIDATION', '请填写企业微信群机器人的 Webhook 地址');
  const e = p.data.enabled ?? {};
  const flags = {
    ...(e.report !== undefined ? { enabledReport: e.report } : {}),
    ...(e.daily !== undefined ? { enabledDaily: e.daily } : {}),
    ...(e.weeklyAuto !== undefined ? { enabledWeeklyAuto: e.weeklyAuto } : {}),
    ...(e.notice !== undefined ? { enabledNotice: e.notice } : {}),
  };
  const secret = (url: string) => ({ webhookCipher: new Uint8Array(deps.box.seal(url)), webhookMasked: maskWebhook(url) });
  const current = await loadConfig(deps, scope);
  if (!current) {
    if (!hook) throw new HttpError(400, 'VALIDATION', '请填写企业微信群机器人的 Webhook 地址');
    await deps.db.pushConfig.create({ data: { tenantId: scope.tenantId, ...secret(hook.url), ...flags, updatedBy: userId } });
  } else {
    if (p.data.expectedVersion !== undefined && p.data.expectedVersion !== current.version) throw new HttpError(409, 'CONFLICT', '设置已被其他人修改，请刷新后重试');
    const r = await deps.db.pushConfig.updateMany({ where: { tenantId: scope.tenantId, version: current.version }, data: { ...(hook ? secret(hook.url) : {}), ...flags, updatedBy: userId, version: current.version + 1 } });
    if (r.count === 0) throw new HttpError(409, 'CONFLICT', '设置已被其他人修改，请刷新后重试');
  }
  return getConfig(deps, scope);
}

export async function deleteConfig(deps: Pick<PushDeps, 'db'>, scope: TenantScope): Promise<void> {
  await deps.db.$transaction(async (tx) => {
    await tx.pushMessage.updateMany({ where: { tenantId: scope.tenantId, status: 'PENDING' }, data: { status: 'CANCELLED', lastError: 'Webhook 已删除' } });
    await tx.pushConfig.deleteMany({ where: { tenantId: scope.tenantId } });
  });
}

/** 解密后的地址，只在发送时使用 */
export function webhookOf(deps: Pick<PushDeps, 'box'>, c: PushConfig): string {
  return deps.box.open(c.webhookCipher);
}

/** 测试消息：同步发送，不去重；每个租户每分钟最多 3 次 */
export async function sendTest(deps: PushDeps, scope: TenantScope): Promise<{ ok: boolean; error?: string }> {
  const c = await loadConfig(deps, scope);
  if (!c) throw new HttpError(400, 'VALIDATION', '请先保存 Webhook 地址');
  const now = pushNow(deps);
  const key = `push:test:${scope.tenantId}:${Math.floor(now.getTime() / 60_000)}`;
  const n = await deps.redis.incr(key);
  if (n === 1) await deps.redis.expire(key, 120);
  if (n > 3) throw new HttpError(429, 'RATE_LIMITED', '测试消息发送太频繁，请一分钟后再试');
  const r = await sendToWebhook(webhookOf(deps, c), TEST_MESSAGE, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
  const error = r.ok ? null : redactSecrets(r.error);
  await deps.db.pushConfig.updateMany({ where: { tenantId: scope.tenantId }, data: { lastTestAt: now, lastTestOk: r.ok } });
  return r.ok ? { ok: true } : { ok: false, error: error ?? '发送失败' };
}
