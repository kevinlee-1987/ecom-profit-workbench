import type { TenantScope } from '../../shared/tenant/scope.js';
import type { IngestDeps } from '../deps.js';
import * as batches from '../repo/batch.repo.js';
import { sellerMessage } from './seller-message.js';

/**
 * 同步状态与批次查询（003 contracts/http-api.md、T027）。其他租户的店铺或批次一律按「不存在」处理（404）。
 */
export class NotFoundError extends Error {
  constructor() {
    super('不存在');
    this.name = 'NotFoundError';
  }
}

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function getBatch(deps: Pick<IngestDeps, 'db'>, scope: TenantScope, batchId: string) {
  const b = await batches.get(deps.db, scope, batchId);
  if (!b) throw new NotFoundError();
  return {
    batchId: b.id,
    storeId: b.storeId,
    kind: b.kind,
    subKind: b.subKind,
    status: b.status,
    rowCount: b.rowCount,
    okCount: b.okCount,
    errorCount: b.errorCount,
    coverageFrom: ymd(b.coverageFrom),
    coverageTo: ymd(b.coverageTo),
    unknownColumns: b.unknownColumns,
    failure: b.failure,
    sellerMessage: sellerMessage(b),
    receivedAt: b.receivedAt.toISOString(),
    finishedAt: b.finishedAt?.toISOString() ?? null,
  };
}

export async function getBatchErrors(deps: Pick<IngestDeps, 'db'>, scope: TenantScope, batchId: string, page: number) {
  const b = await batches.get(deps.db, scope, batchId);
  if (!b) throw new NotFoundError();
  const items = await batches.listErrors(deps.db, scope, batchId, Math.max(1, page));
  return {
    total: b.errorCount,
    items: items.map((e) => ({ rowNumber: e.rowNumber, field: e.field, rawValue: e.rawValue, reason: e.reason })),
  };
}

export async function getSyncStatus(deps: Pick<IngestDeps, 'db' | 'stores'>, scope: TenantScope, storeId: string) {
  if (!(await deps.stores.getBinding(scope, storeId))) throw new NotFoundError();
  const rows = await batches.listSyncStatus(deps.db, scope, storeId);
  const items = await Promise.all(
    rows.map(async (s) => {
      const last = await batches.get(deps.db, scope, s.lastBatchId);
      return {
        kind: s.kind,
        lastSuccessAt: s.lastSuccessAt?.toISOString() ?? null,
        lastResult: s.lastResult,
        lastCount: s.lastCount,
        sellerMessage: last ? sellerMessage(last) : null,
      };
    }),
  );
  return { items };
}
