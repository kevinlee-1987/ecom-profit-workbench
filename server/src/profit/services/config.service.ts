import { z } from 'zod';
import { parseMoney } from '../../ingest/core/money.js';
import { HttpError, notFoundError } from '../../shared/http-error.js';
import { writeEvent } from '../../shared/outbox.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { resolveFeeRules } from '../core/fee-rules.js';
import { PLATFORM_FEE_KINDS } from '../core/types.js';
import type { ProfitDeps } from '../deps.js';
import { validShopType } from '../../platforms/index.js';
import { profitPlatform } from '../platforms.js';

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * 平台费率规则（005 T042）：GET 返回某店铺当前生效的规则，标明来自平台默认值还是租户覆盖；PUT 只写覆盖值。
 * 009：覆盖值可以只对某种店铺类型生效（例如只对天猫店）；读取时只看这家店所在平台、店铺类型为空或相同的覆盖值。
 * 平台默认值在 M0 校准前 calibrated = false，界面不得把它表述为已校准（宪章 2.0.0 原则 VI）。
 */
export async function getFeeRules(deps: Pick<ProfitDeps, 'db' | 'stores'>, scope: TenantScope, storeId: string, now: Date = new Date()) {
  const binding = await deps.stores.getBinding(scope, storeId);
  if (!binding) throw notFoundError('店铺');
  const shopType = binding.shopType ?? null;
  const platform = profitPlatform(binding.platform, shopType);
  const overrides = await deps.db.feeRule.findMany({
    where: { tenantId: scope.tenantId, platform: binding.platform, OR: [{ shopType: null }, ...(shopType ? [{ shopType }] : [])] },
    orderBy: { effectiveFrom: 'desc' },
  });
  const overrideInputs = overrides.map((r) => ({
    id: r.id,
    origin: 'OVERRIDE' as const,
    platform: r.platform,
    shopType: r.shopType,
    storeId: r.storeId,
    categoryId: r.categoryId,
    feeKind: r.feeKind as (typeof PLATFORM_FEE_KINDS)[number],
    method: r.method as 'RATE_OF_INCOME' | 'FIXED_PER_ORDER',
    value: parseMoney(r.value.toString()),
    effectiveFrom: r.effectiveFrom,
    calibrated: true,
  }));
  const current = resolveFeeRules({ storeId, categoryId: null, orderedAt: now }, overrideInputs, platform.feeDefaults, shopType);
  return {
    effective: PLATFORM_FEE_KINDS.map((kind) => {
      const r = current.get(kind);
      return r
        ? { feeKind: kind, origin: r.origin, method: r.method, value: r.value.toString(), effectiveFrom: ymd(r.effectiveFrom), calibrated: r.calibrated, storeId: r.storeId ?? null, categoryId: r.categoryId ?? null }
        : { feeKind: kind, origin: null, method: null, value: null, effectiveFrom: null, calibrated: false, storeId: null, categoryId: null };
    }),
    overrides: overrides.map((r) => ({
      id: r.id,
      feeKind: r.feeKind,
      method: r.method,
      value: r.value.toString(),
      storeId: r.storeId,
      shopType: r.shopType,
      categoryId: r.categoryId,
      effectiveFrom: ymd(r.effectiveFrom),
    })),
  };
}

const putBody = z
  .object({
    storeId: z.string().min(1).max(64),
    /** 为 true 时覆盖值对该租户这个平台的全部店铺生效，否则只对 storeId 生效 */
    allStores: z.boolean().default(false),
    /** 009：和 allStores 一起用，只对这种店铺类型生效（例如只对天猫店） */
    shopType: z.string().min(1).max(20).optional(),
    categoryId: z.string().min(1).max(64).nullable().optional(),
    feeKind: z.enum(PLATFORM_FEE_KINDS),
    method: z.enum(['RATE_OF_INCOME', 'FIXED_PER_ORDER']),
    value: z.string().max(32),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

/** PUT：新增一条租户覆盖值，并向每家受影响的店铺发出 config.changed（what = FEE_RULE） */
export async function putFeeRule(deps: Pick<ProfitDeps, 'db' | 'stores'>, actor: { scope: TenantScope; userId: string }, body: unknown) {
  const p = putBody.safeParse(body);
  if (!p.success) throw new HttpError(400, 'VALIDATION', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  const b = p.data;
  const binding = await deps.stores.getBinding(actor.scope, b.storeId);
  if (!binding) throw notFoundError('店铺');
  let value;
  try {
    value = parseMoney(b.value);
  } catch {
    throw new HttpError(400, 'VALIDATION', 'value 不是有效的数字');
  }
  if (value.isNegative()) throw new HttpError(400, 'VALIDATION', 'value 不能为负数');
  if (b.method === 'RATE_OF_INCOME' && value.gt(1)) throw new HttpError(400, 'VALIDATION', '费率必须在 0 到 1 之间');
  if (b.shopType !== undefined && (!b.allStores || !validShopType(binding.platform, b.shopType))) {
    throw new HttpError(400, 'VALIDATION', 'shopType 只能和 allStores 一起用，并且必须是这个平台的店铺类型');
  }
  const stores = b.allStores
    ? (await deps.stores.listStores(actor.scope)).filter((s) => s.platform === binding.platform && (!b.shopType || s.shopType === b.shopType)).map((s) => s.storeId)
    : [b.storeId];

  return deps.db.$transaction(async (tx) => {
    const rule = await tx.feeRule.create({
      data: {
        tenantId: actor.scope.tenantId,
        platform: binding.platform,
        shopType: b.allStores ? (b.shopType ?? null) : null,
        storeId: b.allStores ? null : b.storeId,
        categoryId: b.categoryId ?? null,
        feeKind: b.feeKind,
        method: b.method,
        value: value.toFixed(8),
        effectiveFrom: new Date(`${b.effectiveFrom}T00:00:00Z`),
        createdBy: actor.userId,
      },
    });
    for (const storeId of stores) {
      await writeEvent(tx, actor.scope, 'config.changed', { storeId, what: 'FEE_RULE', effectiveFrom: b.effectiveFrom });
    }
    return { id: rule.id, stores: stores.length };
  });
}
