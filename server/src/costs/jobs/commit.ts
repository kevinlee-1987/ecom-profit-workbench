import type { CostImportRow } from '../../generated/prisma/client.js';
import type { Tx } from '../../shared/db.js';
import { isUniqueViolation } from '../../shared/http-error.js';
import { log } from '../../shared/log.js';
import { writeEvent } from '../../shared/outbox.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';
import { buildCostChangedEvent, type CostChange } from '../core/affected-range.js';
import { ymd } from '../core/dates.js';
import type { CostKeyScope } from '../core/types.js';
import type { CostDeps } from '../deps.js';
import { append, costSnapshot } from '../repo/change-log.repo.js';
import * as records from '../repo/cost-record.repo.js';
import type { ImportJobPayload } from './queue.js';

/** 预览之后目标记录被他人修改（research R2）：整批不写入 */
class StaleError extends Error {
  constructor() {
    super('预览之后成本已被修改');
    this.name = 'StaleError';
  }
}

const keyOf = (r: CostImportRow): CostKeyScope => {
  if (!r.keyType || !r.keyValue) throw new Error(`预览行 ${r.id} 缺少键`);
  return { keyType: r.keyType, keyValue: r.keyValue, storeId: r.storeId };
};

/**
 * 确认导入（004 T022）：在一个事务中核对版本 → 写成本记录 → 写变更历史 → 写一条 cost.changed 到 outbox → COMMITTED。
 * 只导入正确的行（NEW、CHANGED）；任何一条目标记录的 version 变了，或同键同范围同日期已被他人新建，整批 STALE，不写入任何数据。
 */
export async function runCommit(deps: Pick<CostDeps, 'db'>, payload: ImportJobPayload): Promise<string> {
  const scope = tenantScope(payload.tenantId);
  const batch = await deps.db.costImportBatch.findFirst({ where: { tenantId: scope.tenantId, id: payload.batchId } });
  if (!batch) throw new Error(`导入批次 ${payload.batchId} 不存在`);
  if (batch.status !== 'COMMITTING') return batch.status;
  const actor = batch.confirmedBy ?? batch.createdBy;

  try {
    await deps.db.$transaction(
      async (tx) => {
        const rows = await tx.costImportRow.findMany({
          where: { tenantId: scope.tenantId, batchId: batch.id, action: { in: ['NEW', 'CHANGED'] } },
          orderBy: { rowNumber: 'asc' },
        });
        const changes: CostChange[] = [];
        for (const r of rows) changes.push(await applyRow(tx, scope, r, actor, batch.id));
        const event = buildCostChangedEvent(changes);
        if (event) await writeEvent(tx, scope, 'cost.changed', { ...event });
        const res = await tx.costImportBatch.updateMany({
          where: { tenantId: scope.tenantId, id: batch.id, status: 'COMMITTING' },
          data: { status: 'COMMITTED', committedAt: new Date() },
        });
        if (res.count !== 1) throw new Error(`导入批次 ${batch.id} 状态已变化`);
      },
      { timeout: 180_000 },
    );
  } catch (e) {
    if (e instanceof StaleError || isUniqueViolation(e)) {
      await deps.db.costImportBatch.updateMany({ where: { tenantId: scope.tenantId, id: batch.id, status: 'COMMITTING' }, data: { status: 'STALE' } });
      return 'STALE';
    }
    throw e;
  }
  log('info', 'costs.commit', { tenantId: scope.tenantId, batchId: batch.id });
  return 'COMMITTED';
}

async function applyRow(tx: Tx, scope: TenantScope, r: CostImportRow, actor: string, batchId: string): Promise<CostChange> {
  const key = keyOf(r);
  if (!r.unitCost || !r.effectiveFrom) throw new Error(`预览行 ${r.id} 缺少成本或日期`);
  const unitCost = r.unitCost.toFixed(4);
  const date = ymd(r.effectiveFrom);

  if (r.action === 'CHANGED') {
    if (!r.targetRecordId || r.targetVersion === null) throw new Error(`预览行 ${r.id} 缺少目标记录`);
    const before = await records.get(tx, scope, r.targetRecordId);
    if (!before || before.version !== r.targetVersion) throw new StaleError();
    const after = await records.update(tx, scope, before.id, { unitCost, actor }, r.targetVersion);
    await append(tx, scope, {
      entity: 'COST',
      entityId: after.id,
      action: 'UPDATE',
      before: costSnapshot(before),
      after: costSnapshot(after),
      actorUserId: actor,
      source: 'IMPORT',
      importBatchId: batchId,
    });
    return { key, before: ymd(before.effectiveFrom), after: date };
  }

  // NEW：预览之后同键同范围同日期被别人建了记录时，部分唯一索引冲突 → 整个事务回滚 → STALE
  const created = await records.create(tx, scope, { ...key, unitCost, effectiveFrom: date, actor });
  await append(tx, scope, {
    entity: 'COST',
    entityId: created.id,
    action: 'CREATE',
    after: costSnapshot(created),
    actorUserId: actor,
    source: 'IMPORT',
    importBatchId: batchId,
  });
  return { key, after: date };
}
