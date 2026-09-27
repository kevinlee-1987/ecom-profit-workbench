import { z } from 'zod';
import type { CostRecord, Prisma } from '../../generated/prisma/client.js';
import { matchCost } from '../../profit/core/match-cost.js';
import type { CostRecordInput } from '../../profit/core/schemas.js';
import { D } from '../../shared/decimal.js';
import { HttpError, isUniqueViolation, notFoundError } from '../../shared/http-error.js';
import { writeEvent } from '../../shared/outbox.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { buildCostChangedEvent, type CostChange } from '../core/affected-range.js';
import { parseEffectiveDate, parseUnitCost } from '../core/cell.js';
import { ymd } from '../core/dates.js';
import { KEY_TYPES, type CostKeyScope } from '../core/types.js';
import type { CostDeps } from '../deps.js';
import { append, costSnapshot } from '../repo/change-log.repo.js';
import * as records from '../repo/cost-record.repo.js';
import { assertCanManage, assertStore, storeCount, type Actor } from './common.js';

const PAGE_SIZE = 50;
const duplicateError = () => new HttpError(409, 'DUPLICATE', '同一商品、同一适用范围在这个生效日期已经有成本记录');
const keyOf = (r: CostRecord): CostKeyScope => ({ keyType: r.keyType, keyValue: r.keyValue, storeId: r.storeId });

function validation(msg: string): HttpError {
  return new HttpError(400, 'VALIDATION', msg);
}

function money(raw: string): string {
  const r = parseUnitCost(raw);
  if (!r.ok) throw validation(r.code === 'COST_NEGATIVE' ? '单件成本不能为负数' : '单件成本不是有效的金额（最多 4 位小数）');
  return r.value.toFixed(4);
}

function day(raw: string): string {
  const r = parseEffectiveDate(raw);
  if (!r.ok) throw validation('生效日期格式不对，请填 YYYY-MM-DD');
  return r.value;
}

export function toView(r: CostRecord, stores: number) {
  return {
    id: r.id,
    keyType: r.keyType,
    keyValue: r.keyValue,
    storeId: r.storeId,
    shared: r.storeId === null,
    /** 共用记录影响该租户的全部店铺（US5） */
    affectsStores: r.storeId === null ? stores : 1,
    unitCost: r.unitCost.toFixed(4),
    effectiveFrom: ymd(r.effectiveFrom),
    version: r.version,
    updatedBy: r.updatedBy,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** 成本列表：当前店铺用得到的成本 = 本店记录 + 共用记录，每条标明本店或共用 */
export async function listRecords(
  deps: Pick<CostDeps, 'db' | 'stores'>,
  scope: TenantScope,
  q: { storeId: string; q?: string | null; keyType?: string | null; page?: number },
) {
  await assertStore(deps, scope, q.storeId);
  if (q.keyType && !(KEY_TYPES as readonly string[]).includes(q.keyType)) throw validation(`keyType 必须是 ${KEY_TYPES.join('、')} 之一`);
  const where: Prisma.CostRecordWhereInput = {
    tenantId: scope.tenantId,
    OR: [{ storeId: q.storeId }, { storeId: null }],
    ...(q.keyType ? { keyType: q.keyType as CostRecord['keyType'] } : {}),
    ...(q.q ? { keyValue: { contains: q.q.trim().slice(0, 64) } } : {}),
  };
  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const [total, list, stores] = await Promise.all([
    deps.db.costRecord.count({ where }),
    deps.db.costRecord.findMany({ where, orderBy: [{ keyType: 'asc' }, { keyValue: 'asc' }, { storeId: 'asc' }, { effectiveFrom: 'desc' }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    storeCount(deps, scope),
  ]);
  return { total, page, pageSize: PAGE_SIZE, items: list.map((r) => toView(r, stores)) };
}

async function getOr404(deps: Pick<CostDeps, 'db'>, scope: TenantScope, id: string): Promise<CostRecord> {
  const r = await records.get(deps.db, scope, id);
  if (!r) throw notFoundError('成本记录');
  return r;
}

const repriceBody = z
  .object({
    keyType: z.enum(KEY_TYPES),
    keyValue: z.string().trim().min(1).max(100),
    storeId: z.string().min(1).max(64).nullable().optional(),
    unitCost: z.string().max(32),
    effectiveFrom: z.string().max(32),
  })
  .strict();

/**
 * 调价（US2-1）：从某天起按新成本计算，新建一条记录，之前的订单不受影响。
 * SKU_ID / PRODUCT_ID 必须指定店铺（US5-3）；同键同范围同日期已有记录 → 409 DUPLICATE。
 */
export async function reprice(deps: CostDeps, actor: Actor, body: unknown) {
  await assertCanManage(deps, actor);
  const p = repriceBody.safeParse(body);
  if (!p.success) throw validation(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  const storeId = p.data.storeId ?? null;
  if (p.data.keyType !== 'MERCHANT_CODE' && !storeId) {
    throw new HttpError(400, 'SCOPE_INVALID', '按 SKU ID 或商品 ID 设置的成本只能对单个店铺生效，请指定店铺');
  }
  if (storeId) await assertStore(deps, actor.scope, storeId);
  const unitCost = money(p.data.unitCost);
  const effectiveFrom = day(p.data.effectiveFrom);
  const key: CostKeyScope = { keyType: p.data.keyType, keyValue: p.data.keyValue, storeId };
  try {
    const created = await deps.db.$transaction(async (tx) => {
      const r = await records.create(tx, actor.scope, { ...key, unitCost, effectiveFrom, actor: actor.userId });
      await append(tx, actor.scope, { entity: 'COST', entityId: r.id, action: 'CREATE', after: costSnapshot(r), actorUserId: actor.userId, source: 'ONLINE' });
      await emit(tx, actor.scope, [{ key, after: effectiveFrom }]);
      return r;
    });
    return toView(created, await storeCount(deps, actor.scope));
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateError();
    throw e;
  }
}

const correctBody = z
  .object({ unitCost: z.string().max(32).optional(), effectiveFrom: z.string().max(32).optional(), expectedVersion: z.number().int().min(1) })
  .strict();

/**
 * 修正（US2-2）：直接改原记录，它生效期间的历史订单按修正后的值重算。
 * 版本不一致 → 409 CONFLICT；改后的日期与同键同范围另一条记录重复 → 409 DUPLICATE。
 */
export async function correct(deps: CostDeps, actor: Actor, id: string, body: unknown) {
  await assertCanManage(deps, actor);
  const p = correctBody.safeParse(body);
  if (!p.success) throw validation(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  if (p.data.unitCost === undefined && p.data.effectiveFrom === undefined) throw validation('至少要修改单件成本或生效日期中的一项');
  const patch = {
    ...(p.data.unitCost !== undefined ? { unitCost: money(p.data.unitCost) } : {}),
    ...(p.data.effectiveFrom !== undefined ? { effectiveFrom: day(p.data.effectiveFrom) } : {}),
    actor: actor.userId,
  };
  await getOr404(deps, actor.scope, id);
  try {
    const after = await deps.db.$transaction(async (tx) => {
      const before = await records.get(tx, actor.scope, id);
      if (!before) throw notFoundError('成本记录');
      const r = await records.update(tx, actor.scope, id, patch, p.data.expectedVersion);
      await append(tx, actor.scope, {
        entity: 'COST',
        entityId: id,
        action: 'UPDATE',
        before: costSnapshot(before),
        after: costSnapshot(r),
        actorUserId: actor.userId,
        source: 'ONLINE',
      });
      await emit(tx, actor.scope, [{ key: keyOf(r), before: ymd(before.effectiveFrom), after: ymd(r.effectiveFrom) }]);
      return r;
    });
    return toView(after, await storeCount(deps, actor.scope));
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateError();
    throw e;
  }
}

/** 删除（US2-3）：该记录生效期间的订单改用前一条记录的成本；没有前一条则为「成本缺失」 */
export async function removeRecord(deps: CostDeps, actor: Actor, id: string, expectedVersion: number): Promise<void> {
  await assertCanManage(deps, actor);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw validation('缺少 expectedVersion');
  await deps.db.$transaction(async (tx) => {
    const before = await records.get(tx, actor.scope, id);
    if (!before) throw notFoundError('成本记录');
    await records.remove(tx, actor.scope, id, expectedVersion);
    await append(tx, actor.scope, { entity: 'COST', entityId: id, action: 'DELETE', before: costSnapshot(before), actorUserId: actor.userId, source: 'ONLINE' });
    await emit(tx, actor.scope, [{ key: keyOf(before), before: ymd(before.effectiveFrom) }]);
  });
}

async function emit(tx: Parameters<typeof writeEvent>[0], scope: TenantScope, changes: CostChange[]): Promise<void> {
  const event = buildCostChangedEvent(changes);
  if (event) await writeEvent(tx, scope, 'cost.changed', { ...event });
}

/** 这条记录所在的键 + 范围下的全部记录和变更历史（包括已删除记录的历史） */
export async function history(deps: Pick<CostDeps, 'db' | 'stores'>, scope: TenantScope, id: string) {
  const r = await getOr404(deps, scope, id);
  const key = keyOf(r);
  const [list, logs, stores] = await Promise.all([
    records.findByKeyScope(deps.db, scope, key),
    deps.db.$queryRaw<Array<{ id: string; entityId: string | null; action: string; before: unknown; after: unknown; actorUserId: string; source: string; at: Date }>>`
      SELECT "id", "entityId", "action"::text AS "action", "before", "after", "actorUserId", "source"::text AS "source", "at"
      FROM "CostChangeLog"
      WHERE "tenantId" = ${scope.tenantId} AND "entity" = 'COST'
        AND COALESCE("after", "before")->>'keyType' = ${key.keyType}
        AND COALESCE("after", "before")->>'keyValue' = ${key.keyValue}
        AND (COALESCE("after", "before")->>'storeId') IS NOT DISTINCT FROM ${key.storeId}
      ORDER BY "at" ASC`,
    storeCount(deps, scope),
  ]);
  return {
    key,
    records: list.map((x) => toView(x, stores)),
    changes: logs.map((l) => ({ ...l, at: l.at.toISOString() })),
  };
}

type OrderLite = { id: string; storeId: string; merchantCode: string | null; skuId: string; productId: string; orderedAt: Date };

const asInput = (c: CostRecord): CostRecordInput => ({
  id: c.id,
  tenantId: c.tenantId,
  storeId: c.storeId,
  keyType: c.keyType,
  keyValue: c.keyValue,
  unitCost: D(c.unitCost.toString()),
  effectiveFrom: c.effectiveFrom,
});

/**
 * 删除前预估影响（FR-012）：找出这条记录生效期间匹配该键的候选订单，用 005 的 matchCost 算删除前后的匹配结果，
 * 统计会改变成本的订单数；fallback 表示这些订单删除后改用前一条记录（PREVIOUS_RECORD）还是变为成本缺失（COST_MISSING）。
 */
export async function impact(deps: Pick<CostDeps, 'db'>, scope: TenantScope, id: string) {
  const r = await getOr404(deps, scope, id);
  const siblings = await records.findByKeyScope(deps.db, scope, keyOf(r));
  const next = siblings.find((s) => s.effectiveFrom > r.effectiveFrom);
  const dateTo = next ? ymd(new Date(next.effectiveFrom.getTime() - 86_400_000)) : null;

  const where: Prisma.OrderWhereInput = {
    tenantId: scope.tenantId,
    orderedAt: { gte: r.effectiveFrom, ...(next ? { lt: next.effectiveFrom } : {}) },
    ...(r.keyType === 'MERCHANT_CODE' ? { merchantCode: r.keyValue } : r.keyType === 'SKU_ID' ? { skuId: r.keyValue } : { productId: r.keyValue }),
    ...(r.storeId ? { storeId: r.storeId } : {}),
  };
  const orders: OrderLite[] = await deps.db.order.findMany({ where, select: { id: true, storeId: true, merchantCode: true, skuId: true, productId: true, orderedAt: true } });

  // 候选订单可能用到的全部成本记录（三级键）
  const keys = [
    ...new Set(orders.flatMap((o) => [...(o.merchantCode ? [`MERCHANT_CODE|${o.merchantCode}`] : []), `SKU_ID|${o.skuId}`, `PRODUCT_ID|${o.productId}`])),
  ].map((k) => {
    const [keyType, ...rest] = k.split('|');
    return { keyType: keyType as CostRecord['keyType'], keyValue: rest.join('|') };
  });
  const all = (await records.findByKeys(deps.db, scope, keys)).map(asInput);
  const without = all.filter((c) => c.id !== r.id);

  const hasPrevious = siblings.some((s) => s.effectiveFrom < r.effectiveFrom);
  let affected = 0;
  let missing = 0;
  for (const o of orders) {
    if (matchCost(o, all)?.id !== r.id) continue;
    affected++;
    if (!matchCost(o, without)) missing++;
  }
  return {
    affectedOrders: affected,
    dateFrom: ymd(r.effectiveFrom),
    dateTo,
    fallback: (affected > 0 ? missing === 0 : hasPrevious) ? ('PREVIOUS_RECORD' as const) : ('COST_MISSING' as const),
  };
}

