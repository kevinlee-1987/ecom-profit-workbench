import type { CostRecord } from '../../generated/prisma/client.js';
import type { Db, Tx } from '../../shared/db.js';
import { conflictError, notFoundError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { dateOf } from '../core/dates.js';
import type { CostKeyScope, KeyType } from '../core/types.js';

/** 成本记录仓储（004 T010）：第一个参数都是 TenantScope；storeId 是否属于该租户由 service 层先校验 */
type DbLike = Db | Tx;

export function get(db: DbLike, scope: TenantScope, id: string): Promise<CostRecord | null> {
  return db.costRecord.findFirst({ where: { tenantId: scope.tenantId, id } });
}

/** 某个键在某个范围下的全部记录，按生效日期从早到晚 */
export function findByKeyScope(db: DbLike, scope: TenantScope, k: CostKeyScope): Promise<CostRecord[]> {
  return db.costRecord.findMany({
    where: { tenantId: scope.tenantId, keyType: k.keyType, keyValue: k.keyValue, storeId: k.storeId },
    orderBy: { effectiveFrom: 'asc' },
  });
}

/** 批量取出这些键的全部记录（本店和共用都取），供预览比对 */
export async function findByKeys(db: DbLike, scope: TenantScope, keys: ReadonlyArray<Pick<CostKeyScope, 'keyType' | 'keyValue'>>): Promise<CostRecord[]> {
  const byType = new Map<KeyType, Set<string>>();
  for (const k of keys) {
    const set = byType.get(k.keyType) ?? new Set<string>();
    set.add(k.keyValue);
    byType.set(k.keyType, set);
  }
  if (byType.size === 0) return [];
  const out: CostRecord[] = [];
  for (const [keyType, values] of byType) {
    const list = [...values];
    for (let i = 0; i < list.length; i += 5000) {
      out.push(
        ...(await db.costRecord.findMany({
          where: { tenantId: scope.tenantId, keyType, keyValue: { in: list.slice(i, i + 5000) } },
          orderBy: { effectiveFrom: 'asc' },
        })),
      );
    }
  }
  return out;
}

export function create(
  db: DbLike,
  scope: TenantScope,
  d: CostKeyScope & { unitCost: string; effectiveFrom: string; actor: string },
): Promise<CostRecord> {
  return db.costRecord.create({
    data: {
      tenantId: scope.tenantId,
      keyType: d.keyType,
      keyValue: d.keyValue,
      storeId: d.storeId,
      unitCost: d.unitCost,
      effectiveFrom: dateOf(d.effectiveFrom),
      createdBy: d.actor,
      updatedBy: d.actor,
    },
  });
}

/** 乐观锁更新：版本不一致抛 409 CONFLICT，记录不存在抛 404 */
export async function update(
  db: DbLike,
  scope: TenantScope,
  id: string,
  patch: { unitCost?: string; effectiveFrom?: string; actor: string },
  expectedVersion: number,
): Promise<CostRecord> {
  const res = await db.costRecord.updateMany({
    where: { tenantId: scope.tenantId, id, version: expectedVersion },
    data: {
      ...(patch.unitCost !== undefined ? { unitCost: patch.unitCost } : {}),
      ...(patch.effectiveFrom !== undefined ? { effectiveFrom: dateOf(patch.effectiveFrom) } : {}),
      updatedBy: patch.actor,
      updatedAt: new Date(),
      version: { increment: 1 },
    },
  });
  if (res.count !== 1) throw (await get(db, scope, id)) ? conflictError() : notFoundError('成本记录');
  const after = await get(db, scope, id);
  if (!after) throw notFoundError('成本记录');
  return after;
}

export async function remove(db: DbLike, scope: TenantScope, id: string, expectedVersion: number): Promise<void> {
  const res = await db.costRecord.deleteMany({ where: { tenantId: scope.tenantId, id, version: expectedVersion } });
  if (res.count !== 1) throw (await get(db, scope, id)) ? conflictError() : notFoundError('成本记录');
}
