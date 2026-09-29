import { z } from 'zod';
import type { Store } from '../generated/prisma/client.js';
import type { UserContext } from '../auth/session-resolver.js';
import { writeAudit } from '../shared/audit.js';
import type { Db, Tx } from '../shared/db.js';
import { forbiddenError, HttpError, isUniqueViolation, notFoundError } from '../shared/http-error.js';
import { notify } from '../shared/notifications.js';
import { writeEvent } from '../shared/outbox.js';
import { roleCan, type Action } from '../shared/permissions.js';
import type { Redis } from '../shared/redis.js';
import { tenantScope, type TenantScope } from '../shared/tenant/scope.js';
import { displayLabel, isPlatform, platform as platformOf, validShopType } from '../platforms/index.js';
import { getCurrentPlan } from './plans.js';
import { assertStoreTransition, cooldownRemainingSec, DELETE_GRACE_MS } from './store-state.js';

/**
 * 店铺绑定、转移、解绑（001 research R9、R10，T034）。
 * 同一家平台店铺同一时刻只能被一个租户绑定（部分唯一索引兜底）；转移时新建一条店铺记录（新的 storeId），
 * 原租户的历史数据留在旧 storeId 上，新租户看不到。
 */
export interface StoreDeps {
  db: Db;
  redis: Redis;
}

export const BIND_PER_HOUR = 10;

export interface StoreView {
  storeId: string;
  platform: string;
  /** 009：淘宝平台为 TAOBAO / TMALL；拼多多为 null */
  shopType: string | null;
  /** 显示名：拼多多、淘宝、天猫 */
  platformLabel: string;
  platformStoreId: string;
  name: string;
  status: string;
  syncEnabled: boolean;
  boundAt: string;
  deleteAfter: string | null;
}

const view = (s: Store): StoreView => ({
  storeId: s.id,
  platform: s.platform,
  shopType: s.shopType,
  platformLabel: displayLabel(s.platform, s.shopType),
  platformStoreId: s.platformStoreId,
  name: s.name,
  status: s.status,
  syncEnabled: s.syncEnabled,
  boundAt: s.boundAt.toISOString(),
  deleteAfter: s.deleteAfter?.toISOString() ?? null,
});

function need(actor: UserContext, action: Action): void {
  if (!roleCan(actor.role, action)) throw forbiddenError();
}

/** 当前租户的店铺（ACTIVE、UNBOUND、PENDING_DELETE，未清除的） */
export async function listStores(db: Db, scope: TenantScope): Promise<StoreView[]> {
  const list = await db.store.findMany({
    where: { tenantId: scope.tenantId, status: { in: ['ACTIVE', 'UNBOUND', 'PENDING_DELETE'] }, purgedAt: null },
    orderBy: { boundAt: 'asc' },
  });
  return list.map(view);
}

/** 这家平台店铺当前的有效绑定（任意租户）：身份层的跨租户查询，只取 id、tenantId 和店铺类型 */
async function activeBinding(db: Db | Tx, platform: string, platformStoreId: string): Promise<{ id: string; tenantId: string; shopType: string | null } | null> {
  const rows = await db.$queryRaw<Array<{ id: string; tenantId: string; shopType: string | null }>>`
    SELECT "id", "tenantId", "shopType" FROM "Store" WHERE "platform" = ${platform} AND "platformStoreId" = ${platformStoreId} AND "status" = 'ACTIVE' LIMIT 1`;
  return rows[0] ?? null;
}

async function lastTransferAt(db: Db | Tx, platform: string, platformStoreId: string): Promise<Date | null> {
  const t = await db.storeTransferAudit.findFirst({ where: { platform, platformStoreId }, orderBy: { at: 'desc' }, select: { at: true } });
  return t?.at ?? null;
}

async function assertUnderPlanLimit(db: Db | Tx, scope: TenantScope): Promise<void> {
  const plan = await getCurrentPlan(db, scope);
  if (plan.limits.maxStores === null) return;
  const active = await db.store.count({ where: { tenantId: scope.tenantId, status: 'ACTIVE' } });
  if (active >= plan.limits.maxStores) throw new HttpError(403, 'PLAN_LIMIT', `当前套餐最多绑定 ${plan.limits.maxStores} 家店铺，请升级套餐`, { maxStores: plan.limits.maxStores });
}

async function rateLimitBind(redis: Redis, userId: string): Promise<void> {
  const key = `rate:store-bind:${userId}:${Math.floor(Date.now() / 3_600_000)}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 3600);
  if (n > BIND_PER_HOUR) throw new HttpError(429, 'RATE_LIMITED', '绑定太频繁，请稍后再试');
}

/** 平台来自注册表；店铺类型按平台校验（009：淘宝平台必填，拼多多不能带） */
const platformFields = {
  platform: z.string().refine(isPlatform),
  shopType: z.string().trim().min(1).max(20).optional(),
  platformStoreId: z.string().trim().min(1).max(64),
};
const shopTypeOk = (b: { platform: string; shopType?: string | undefined }) => isPlatform(b.platform) && validShopType(b.platform, b.shopType ?? null);

const bindBody = z.object({ ...platformFields, storeName: z.string().trim().min(1).max(100) }).refine(shopTypeOk);

const SHOP_TYPE_CHANGED = () => new HttpError(409, 'SHOP_TYPE_CHANGED', '店铺类型已变化，请先在网页上解绑原来的店，再重新绑定');

/** 已有有效绑定、本次识别的店铺类型不同时拒绝（009 data-model A1：不在原记录上改类型） */
function assertSameShopType(bound: { shopType: string | null }, shopType: string | null): void {
  if ((bound.shopType ?? null) !== shopType) throw SHOP_TYPE_CHANGED();
}

/**
 * 绑定（US4-1、US4-2）：同一租户重复绑定幂等；同一租户解绑过的店铺恢复为 ACTIVE（沿用原 storeId）；
 * 被其他租户绑定时 409 BOUND_TO_OTHER_TENANT（冷却期内为 TRANSFER_COOLDOWN）；超过套餐店铺数 403 PLAN_LIMIT。
 */
export async function bindStore(deps: StoreDeps, actor: UserContext, body: unknown, now: Date = new Date()): Promise<{ storeId: string; status: 'BOUND' }> {
  need(actor, 'store.bind');
  const p = bindBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '缺少平台、店铺 ID 或店铺名称，或者店铺类型不对');
  const { platform, platformStoreId, storeName } = p.data;
  const shopType = p.data.shopType ?? null;
  await rateLimitBind(deps.redis, actor.userId);

  const bound = await activeBinding(deps.db, platform, platformStoreId);
  if (bound?.tenantId === actor.scope.tenantId) {
    assertSameShopType(bound, shopType);
    return { storeId: bound.id, status: 'BOUND' };
  }
  if (bound) {
    const left = cooldownRemainingSec(await lastTransferAt(deps.db, platform, platformStoreId), now);
    if (left > 0) throw new HttpError(409, 'TRANSFER_COOLDOWN', '这家店铺 7 天内已经转移过，请联系客服处理', { retryAfter: left });
    throw new HttpError(409, 'BOUND_TO_OTHER_TENANT', '这家店铺已被其他账号绑定，确认后可以转移到当前账号', { canTransfer: true });
  }

  try {
    return await deps.db.$transaction(async (tx) => {
      await assertUnderPlanLimit(tx, actor.scope);
      // 解绑过的同类型店铺恢复原记录；类型变了就建新店（原店的历史数据保持原来的口径）
      const previous = await tx.store.findFirst({ where: { tenantId: actor.scope.tenantId, platform, shopType, platformStoreId, status: 'UNBOUND', purgedAt: null }, orderBy: { boundAt: 'desc' } });
      let store: Store;
      if (previous) {
        assertStoreTransition(previous.status, 'ACTIVE');
        await tx.store.updateMany({ where: { tenantId: actor.scope.tenantId, id: previous.id }, data: { status: 'ACTIVE', syncEnabled: true, name: storeName, boundBy: actor.userId, boundAt: now } });
        store = { ...previous, status: 'ACTIVE', name: storeName };
      } else {
        store = await tx.store.create({ data: { tenantId: actor.scope.tenantId, platform, shopType, platformStoreId, name: storeName, status: 'ACTIVE', boundBy: actor.userId, boundAt: now } });
      }
      await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'store.bind', targetType: 'Store', targetId: store.id, after: { platform, shopType, platformStoreId, name: storeName } });
      return { storeId: store.id, status: 'BOUND' as const };
    });
  } catch (e) {
    // 并发绑定：部分唯一索引冲突，按最新状态重新判断
    if (isUniqueViolation(e)) throw new HttpError(409, 'BOUND_TO_OTHER_TENANT', '这家店铺已被其他账号绑定，确认后可以转移到当前账号', { canTransfer: true });
    throw e;
  }
}

/** 转移的共同部分：原记录 TRANSFERRED_OUT，新租户新建一条 ACTIVE；写转移记录、审计、通知原租户、发出 store.transferred */
async function doTransfer(
  tx: Tx,
  p: {
    from: { id: string; tenantId: string };
    toTenantId: string;
    platform: string;
    platformStoreId: string;
    /** 新店铺记录的店铺类型；不传时沿用原店（运营方批准的转移） */
    shopType?: string | null;
    name: string;
    actorUserId: string | null;
    operatorId: string | null;
    reason: string;
    now: Date;
  },
): Promise<string> {
  const old = await tx.store.findFirst({ where: { tenantId: p.from.tenantId, id: p.from.id } });
  if (!old || old.status !== 'ACTIVE') throw new HttpError(409, 'CONFLICT', '店铺状态已变化，请重试');
  assertStoreTransition(old.status, 'TRANSFERRED_OUT');
  // 先让出唯一索引，再建新记录
  await tx.store.updateMany({ where: { tenantId: old.tenantId, id: old.id }, data: { status: 'TRANSFERRED_OUT', syncEnabled: false } });
  const fresh = await tx.store.create({
    data: { tenantId: p.toTenantId, platform: p.platform, shopType: p.shopType === undefined ? old.shopType : p.shopType, platformStoreId: p.platformStoreId, name: p.name, status: 'ACTIVE', boundBy: p.actorUserId ?? p.operatorId ?? 'operator', boundAt: p.now },
  });
  await tx.store.updateMany({ where: { tenantId: old.tenantId, id: old.id }, data: { transferredToStoreId: fresh.id } });
  await tx.storeTransferAudit.create({
    data: {
      platform: p.platform,
      platformStoreId: p.platformStoreId,
      fromTenantId: old.tenantId,
      fromStoreId: old.id,
      toTenantId: p.toTenantId,
      toStoreId: fresh.id,
      actorUserId: p.actorUserId,
      approvedByOperatorId: p.operatorId,
      reason: p.reason,
      at: p.now,
    },
  });
  const actor = p.operatorId ? { actorType: 'OPERATOR' as const, actorId: p.operatorId } : { actorType: 'USER' as const, actorId: p.actorUserId ?? '' };
  const detail = { platform: p.platform, shopType: fresh.shopType, platformStoreId: p.platformStoreId, fromStoreId: old.id, toStoreId: fresh.id };
  await writeAudit(tx, { tenantId: old.tenantId, ...actor, action: 'store.transfer', targetType: 'Store', targetId: old.id, before: { status: 'ACTIVE' }, after: { status: 'TRANSFERRED_OUT', ...detail }, reason: p.reason });
  await writeAudit(tx, { tenantId: p.toTenantId, ...actor, action: 'store.transfer', targetType: 'Store', targetId: fresh.id, after: { status: 'ACTIVE', ...detail }, reason: p.reason });
  await notify(tx, tenantScope(old.tenantId), { type: 'STORE_TRANSFERRED_OUT', payload: { storeName: old.name, platform: p.platform, at: p.now.toISOString() } });
  await writeEvent(tx, tenantScope(p.toTenantId), 'store.transferred', {
    fromTenantId: old.tenantId,
    fromStoreId: old.id,
    toTenantId: p.toTenantId,
    toStoreId: fresh.id,
    platform: p.platform,
    shopType: fresh.shopType,
    platformStoreId: p.platformStoreId,
    at: p.now.toISOString(),
  });
  return fresh.id;
}

const transferBody = z.object({ ...platformFields, storeName: z.string().trim().min(1).max(100).optional(), confirm: z.literal(true) }).refine(shopTypeOk);

/** 确认转移（US4-3、US4-4）：冷却期内拒绝，请联系客服（运营方可以批准） */
export async function transferStore(deps: StoreDeps, actor: UserContext, body: unknown, now: Date = new Date()): Promise<{ storeId: string }> {
  need(actor, 'store.transfer');
  const p = transferBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '需要确认转移（confirm: true），并且平台和店铺类型要对');
  const bound = await activeBinding(deps.db, p.data.platform, p.data.platformStoreId);
  if (!bound) throw notFoundError('店铺绑定');
  // 转移到当前账号时新建一条店铺记录，带这次识别到的店铺类型（原账号的历史数据留在原记录上，009 代码审查）；
  // 只有已经在当前账号下时才要求类型一致，类型变了要先解绑再绑定
  if (bound.tenantId === actor.scope.tenantId) {
    assertSameShopType(bound, p.data.shopType ?? null);
    return { storeId: bound.id };
  }
  const left = cooldownRemainingSec(await lastTransferAt(deps.db, p.data.platform, p.data.platformStoreId), now);
  if (left > 0) throw new HttpError(409, 'TRANSFER_COOLDOWN', '这家店铺 7 天内已经转移过，请联系客服处理', { retryAfter: left });
  const storeId = await deps.db.$transaction(async (tx) => {
    await assertUnderPlanLimit(tx, actor.scope);
    const name = p.data.storeName ?? (await tx.store.findFirst({ where: { tenantId: bound.tenantId, id: bound.id }, select: { name: true } }))?.name ?? p.data.platformStoreId;
    return doTransfer(tx, { from: bound, toTenantId: actor.scope.tenantId, platform: p.data.platform, platformStoreId: p.data.platformStoreId, shopType: p.data.shopType ?? null, name, actorUserId: actor.userId, operatorId: null, reason: 'seller_confirmed', now });
  });
  return { storeId };
}

/** 运营方批准冷却期内的转移（T054 使用） */
export async function approveTransferByOperator(
  deps: StoreDeps,
  operatorId: string,
  p: { platform: string; platformStoreId: string; toTenantId: string; reason: string },
  now: Date = new Date(),
): Promise<{ storeId: string }> {
  platformOf(p.platform); // 不认识的平台直接报错
  const bound = await activeBinding(deps.db, p.platform, p.platformStoreId);
  if (!bound) throw notFoundError('店铺绑定');
  if (bound.tenantId === p.toTenantId) return { storeId: bound.id };
  const tenant = await deps.db.tenant.findUnique({ where: { id: p.toTenantId } });
  if (!tenant) throw notFoundError('租户');
  const storeId = await deps.db.$transaction(async (tx) => {
    const name = (await tx.store.findFirst({ where: { tenantId: bound.tenantId, id: bound.id }, select: { name: true } }))?.name ?? p.platformStoreId;
    return doTransfer(tx, { from: bound, toTenantId: p.toTenantId, platform: p.platform, platformStoreId: p.platformStoreId, name, actorUserId: null, operatorId, reason: p.reason, now });
  });
  return { storeId };
}

/**
 * 解绑（US4-5）：保留数据 → UNBOUND（停止同步，历史数据可以查看）；删除数据 → PENDING_DELETE，30 天后永久删除，期间可以撤销
 */
export async function unbindStore(deps: StoreDeps, actor: UserContext, storeId: string, body: unknown, now: Date = new Date()): Promise<StoreView> {
  need(actor, 'store.unbind');
  const p = z.object({ deleteData: z.boolean() }).safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', '请选择是否删除数据（deleteData）');
  return deps.db.$transaction(async (tx) => {
    const s = await tx.store.findFirst({ where: { tenantId: actor.scope.tenantId, id: storeId, purgedAt: null } });
    if (!s) throw notFoundError('店铺');
    const to = p.data.deleteData ? 'PENDING_DELETE' : 'UNBOUND';
    assertStoreTransition(s.status, to);
    const deleteAfter = p.data.deleteData ? new Date(now.getTime() + DELETE_GRACE_MS) : null;
    await tx.store.updateMany({ where: { tenantId: actor.scope.tenantId, id: s.id }, data: { status: to, syncEnabled: false, deleteAfter } });
    await writeAudit(tx, {
      tenantId: actor.scope.tenantId,
      actorType: 'USER',
      actorId: actor.userId,
      action: p.data.deleteData ? 'store.delete_request' : 'store.unbind',
      targetType: 'Store',
      targetId: s.id,
      before: { status: s.status },
      after: { status: to, deleteAfter: deleteAfter?.toISOString() ?? null },
    });
    if (deleteAfter) await notify(tx, actor.scope, { type: 'DELETE_SCHEDULED', payload: { storeName: s.name, deleteAfter: deleteAfter.toISOString() } });
    return view({ ...s, status: to, syncEnabled: false, deleteAfter });
  });
}

/** 30 天内撤销删除：恢复为 UNBOUND（数据可以查看，想继续同步需要重新绑定） */
export async function cancelStoreDelete(deps: StoreDeps, actor: UserContext, storeId: string): Promise<StoreView> {
  need(actor, 'store.unbind');
  return deps.db.$transaction(async (tx) => {
    const s = await tx.store.findFirst({ where: { tenantId: actor.scope.tenantId, id: storeId, purgedAt: null } });
    if (!s) throw notFoundError('店铺');
    if (s.status !== 'PENDING_DELETE') throw new HttpError(409, 'INVALID_STATE', '这家店铺没有在等待删除');
    assertStoreTransition(s.status, 'UNBOUND');
    await tx.store.updateMany({ where: { tenantId: actor.scope.tenantId, id: s.id }, data: { status: 'UNBOUND', deleteAfter: null } });
    await writeAudit(tx, { tenantId: actor.scope.tenantId, actorType: 'USER', actorId: actor.userId, action: 'store.delete_cancel', targetType: 'Store', targetId: s.id, before: { status: 'PENDING_DELETE' }, after: { status: 'UNBOUND' } });
    return view({ ...s, status: 'UNBOUND', deleteAfter: null });
  });
}
