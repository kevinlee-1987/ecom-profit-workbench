import { z } from 'zod';
import type { Prisma, SellerFeeConfig } from '../../generated/prisma/client.js';
import { parseMoney } from '../../ingest/core/money.js';
import type { Tx } from '../../shared/db.js';
import { D, type Dec } from '../../shared/decimal.js';
import { conflictError, HttpError, isUniqueViolation, notFoundError } from '../../shared/http-error.js';
import { writeEvent } from '../../shared/outbox.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { parseEffectiveDate } from '../core/cell.js';
import { dateOf, todayShanghai, ymd } from '../core/dates.js';
import { EVENT_FIELD, FEE_FIELDS, nextFeeRow, type FeeField, type FeeInput, type FeeValues } from '../core/seller-fee.js';
import type { CostDeps } from '../deps.js';
import { append } from '../repo/change-log.repo.js';
import { assertCanManage, assertStore, type Actor } from './common.js';
import { isSellerFeeConfigured } from './seller-fee-status.js';

const FIELD_LABEL: Record<FeeField, string> = { waybillPerOrder: '面单费', packagingPerUnit: '包材赠品费', returnRecoveryRatio: '退货可回收比例' };

const toValues = (r: SellerFeeConfig): FeeValues => ({
  waybillPerOrder: r.waybillPerOrder ? D(r.waybillPerOrder.toString()) : null,
  packagingPerUnit: r.packagingPerUnit ? D(r.packagingPerUnit.toString()) : null,
  returnRecoveryRatio: r.returnRecoveryRatio ? D(r.returnRecoveryRatio.toString()) : null,
});

function view(r: SellerFeeConfig) {
  return {
    id: r.id,
    productId: r.productId,
    waybillPerOrder: r.waybillPerOrder?.toFixed(4) ?? null,
    packagingPerUnit: r.packagingPerUnit?.toFixed(4) ?? null,
    returnRecoveryRatio: r.returnRecoveryRatio?.toFixed(4) ?? null,
    effectiveFrom: ymd(r.effectiveFrom),
    version: r.version,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  };
}

function snapshot(r: SellerFeeConfig): Prisma.InputJsonValue {
  const v = view(r);
  return { ...v, storeId: r.storeId };
}

/** 当前生效的一行（生效日期 ≤ 今天中最晚的） */
function current(rows: readonly SellerFeeConfig[], today: string): SellerFeeConfig | null {
  let best: SellerFeeConfig | null = null;
  for (const r of rows) if (ymd(r.effectiveFrom) <= today && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return best;
}

/** GET /api/seller-fee：configured、当前生效的店铺默认值、各商品覆盖（每个商品最新一行）、全部历史 */
export async function getSellerFee(deps: Pick<CostDeps, 'db' | 'stores'>, scope: TenantScope, storeId: string, now: Date = new Date()) {
  await assertStore(deps, scope, storeId);
  const today = todayShanghai(now);
  const rows = await deps.db.sellerFeeConfig.findMany({ where: { tenantId: scope.tenantId, storeId }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  const byProduct = new Map<string, SellerFeeConfig[]>();
  for (const r of rows) if (r.productId) byProduct.set(r.productId, [...(byProduct.get(r.productId) ?? []), r]);
  const storeDefault = current(rows.filter((r) => !r.productId), today);
  return {
    configured: await isSellerFeeConfigured(deps.db, scope, storeId, now),
    storeDefault: storeDefault ? view(storeDefault) : null,
    overrides: [...byProduct.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, list]) => view(current(list, today) ?? (list[0] as SellerFeeConfig))),
    history: rows.map(view),
  };
}

// ——— 写入 ———

const optMoney = (field: FeeField) =>
  z
    .string()
    .max(32)
    .nullable()
    .optional()
    .transform((s, ctx): Dec | null | undefined => {
      if (s === undefined || s === null) return s;
      let d: Dec;
      try {
        d = parseMoney(s);
      } catch {
        ctx.addIssue({ code: 'custom', message: `${FIELD_LABEL[field]}不是有效的数字` });
        return z.NEVER;
      }
      if (d.isNegative()) ctx.addIssue({ code: 'custom', message: `${FIELD_LABEL[field]}不能为负数` });
      if (field === 'returnRecoveryRatio' && d.gt(1)) ctx.addIssue({ code: 'custom', message: '退货可回收比例必须在 0 到 1 之间' });
      return d;
    });

const baseBody = {
  storeId: z.string().min(1).max(64),
  waybillPerOrder: optMoney('waybillPerOrder'),
  packagingPerUnit: optMoney('packagingPerUnit'),
  returnRecoveryRatio: optMoney('returnRecoveryRatio'),
  effectiveFrom: z.string().max(32),
  expectedVersion: z.number().int().min(1).optional(),
};
const feeBody = z.object(baseBody).strict();

function parseBody(body: unknown) {
  const p = feeBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', p.error.issues.map((i) => i.message).join('；'));
  const d = parseEffectiveDate(p.data.effectiveFrom);
  if (!d.ok) throw new HttpError(400, 'VALIDATION', '生效日期格式不对，请填 YYYY-MM-DD');
  const input: FeeInput = {};
  for (const f of FEE_FIELDS) if (p.data[f] !== undefined) input[f] = p.data[f];
  return { storeId: p.data.storeId, effectiveFrom: d.value, expectedVersion: p.data.expectedVersion, input };
}

/**
 * 写入一行配置（店铺默认或某商品覆盖）：
 * - 同一范围同一生效日期已有一行 → 视为修改那一行，必须带 expectedVersion 且一致（否则 409）
 * - 否则新增一行，没传的字段从同一范围的上一行复制
 * 每次写入都记变更历史；有字段变化时发出 config.changed（fields 为变化的字段）。
 */
async function putRow(deps: CostDeps, actor: Actor, productId: string | null, body: unknown) {
  await assertCanManage(deps, actor);
  const b = parseBody(body);
  if (productId !== null && (productId.length === 0 || productId.length > 64)) throw new HttpError(400, 'VALIDATION', '商品ID 不合法');
  await assertStore(deps, actor.scope, b.storeId);
  const scope = actor.scope;
  const where = { tenantId: scope.tenantId, storeId: b.storeId, productId };

  try {
    return await deps.db.$transaction(async (tx) => {
      const rows = await tx.sellerFeeConfig.findMany({ where, orderBy: { effectiveFrom: 'asc' } });
      const same = rows.find((r) => ymd(r.effectiveFrom) === b.effectiveFrom);
      const prev = same ?? [...rows].reverse().find((r) => ymd(r.effectiveFrom) < b.effectiveFrom) ?? null;
      const next = nextFeeRow(prev ? toValues(prev) : null, b.input, productId === null);
      if (next.missing.length > 0) {
        throw new HttpError(400, 'VALIDATION', `店铺默认值需要填写：${next.missing.map((f) => FIELD_LABEL[f]).join('、')}`);
      }
      const data = {
        waybillPerOrder: next.values.waybillPerOrder?.toFixed(4) ?? null,
        packagingPerUnit: next.values.packagingPerUnit?.toFixed(4) ?? null,
        returnRecoveryRatio: next.values.returnRecoveryRatio?.toFixed(8) ?? null,
      };

      let saved: SellerFeeConfig;
      if (same) {
        if (b.expectedVersion !== same.version) throw b.expectedVersion === undefined ? new HttpError(409, 'DUPLICATE', '这个生效日期已经有一条设置，请带上版本号修改它') : conflictError();
        const res = await tx.sellerFeeConfig.updateMany({ where: { tenantId: scope.tenantId, id: same.id, version: same.version }, data: { ...data, version: { increment: 1 } } });
        if (res.count !== 1) throw conflictError();
        saved = (await tx.sellerFeeConfig.findFirst({ where: { tenantId: scope.tenantId, id: same.id } })) as SellerFeeConfig;
        await append(tx, scope, { entity: 'SELLER_FEE', entityId: saved.id, action: 'UPDATE', before: snapshot(same), after: snapshot(saved), actorUserId: actor.userId, source: 'ONLINE' });
      } else {
        saved = await tx.sellerFeeConfig.create({
          data: { tenantId: scope.tenantId, storeId: b.storeId, productId, ...data, effectiveFrom: dateOf(b.effectiveFrom), createdBy: actor.userId },
        });
        await append(tx, scope, { entity: 'SELLER_FEE', entityId: saved.id, action: 'CREATE', after: snapshot(saved), actorUserId: actor.userId, source: 'ONLINE' });
      }
      if (next.changed.length > 0) await emit(tx, scope, b.storeId, productId, b.effectiveFrom, next.changed);
      return view(saved);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflictError();
    throw e;
  }
}

async function emit(tx: Tx, scope: TenantScope, storeId: string, productId: string | null, effectiveFrom: string, fields: readonly FeeField[]): Promise<void> {
  await writeEvent(tx, scope, 'config.changed', {
    storeId,
    what: 'SELLER_FEE',
    ...(productId ? { productId } : {}),
    effectiveFrom,
    fields: fields.map((f) => EVENT_FIELD[f]),
  });
}

export const putStoreDefault = (deps: CostDeps, actor: Actor, body: unknown) => putRow(deps, actor, null, body);
export const putProduct = (deps: CostDeps, actor: Actor, productId: string, body: unknown) => putRow(deps, actor, productId, body);

/** 删除某商品的覆盖设置（全部生效日期的行）；expectedVersion 对应该商品最新一行的版本 */
export async function deleteProduct(deps: CostDeps, actor: Actor, productId: string, storeId: string, expectedVersion: number): Promise<void> {
  await assertCanManage(deps, actor);
  await assertStore(deps, actor.scope, storeId);
  const scope = actor.scope;
  await deps.db.$transaction(async (tx) => {
    const rows = await tx.sellerFeeConfig.findMany({ where: { tenantId: scope.tenantId, storeId, productId }, orderBy: { effectiveFrom: 'asc' } });
    const latest = rows.at(-1);
    if (!latest) throw notFoundError('商品覆盖设置');
    if (latest.version !== expectedVersion) throw conflictError();
    await tx.sellerFeeConfig.deleteMany({ where: { tenantId: scope.tenantId, storeId, productId } });
    for (const r of rows) {
      await append(tx, scope, { entity: 'SELLER_FEE', entityId: r.id, action: 'DELETE', before: snapshot(r), actorUserId: actor.userId, source: 'ONLINE' });
    }
    await emit(tx, scope, storeId, productId, ymd((rows[0] as SellerFeeConfig).effectiveFrom), FEE_FIELDS);
  });
}
