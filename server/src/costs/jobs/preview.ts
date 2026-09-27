import type { CostImportBatch, Prisma } from '../../generated/prisma/client.js';
import { detectFormat, listSheets, readRows, readXlsxSheet } from '../../ingest/core/readers.js';
import { UnreadableFileError } from '../../ingest/core/types.js';
import { D } from '../../shared/decimal.js';
import { log } from '../../shared/log.js';
import { tenantScope, type TenantScope } from '../../shared/tenant/scope.js';
import { dateOf, todayShanghai, ymd } from '../core/dates.js';
import { parseSheet } from '../core/parse-sheet.js';
import { countActions, decideRow, markDuplicates, type ExistingRecord, type ParsedRow, type PreviewRow } from '../core/preview.js';
import { SHEET_NAMES } from '../core/template-columns.js';
import { keyScopeId, type Sheet } from '../core/types.js';
import type { CostDeps } from '../deps.js';
import * as records from '../repo/cost-record.repo.js';
import { storeCount } from '../services/common.js';
import type { ImportJobPayload } from './queue.js';

/** 预览批次保留 24 小时，过期后由 expire-imports 清理 */
export const PREVIEW_TTL_MS = 24 * 60 * 60_000;

async function readSheets(path: string, batch: CostImportBatch): Promise<Array<{ sheet: Sheet; rows: string[][] }> | null> {
  if ((await detectFormat(path)) === 'csv') {
    const sheet: Sheet = batch.csvSheet === 'PRODUCT' ? 'PRODUCT' : 'SKU';
    const rows: string[][] = [];
    for await (const r of readRows(path)) rows.push(r);
    return [{ sheet, rows }];
  }
  const names = await listSheets(path);
  const out: Array<{ sheet: Sheet; rows: string[][] }> = [];
  for (const sheet of ['SKU', 'PRODUCT'] as const) {
    if (!names.includes(SHEET_NAMES[sheet])) continue;
    const rows = await readXlsxSheet(path, SHEET_NAMES[sheet]);
    if (rows) out.push({ sheet, rows });
  }
  return out.length > 0 ? out : null;
}

/**
 * 成本导入预览（004 T021，research R1–R3）：解析 → 与现有成本比对 → 写入预览行 → PREVIEW_READY。
 * 不写任何成本记录；文件读完即删除，不保存原件。
 */
export async function runPreview(deps: CostDeps, payload: ImportJobPayload, now: Date = new Date()): Promise<string> {
  const scope = tenantScope(payload.tenantId);
  const batch = await deps.db.costImportBatch.findFirst({ where: { tenantId: scope.tenantId, id: payload.batchId } });
  if (!batch) throw new Error(`导入批次 ${payload.batchId} 不存在`);
  if (batch.status !== 'PARSING') return batch.status;
  const path = deps.incoming.path(scope, batch.storeId, batch.id);

  try {
    let sheets: Awaited<ReturnType<typeof readSheets>>;
    try {
      sheets = await readSheets(path, batch);
    } catch (e) {
      if (e instanceof UnreadableFileError) return reject(deps, scope, batch.id, ['文件无法读取，请用模板重新填写后上传']);
      throw e;
    }
    if (!sheets) return reject(deps, scope, batch.id, [`工作表「${SHEET_NAMES.SKU}」或「${SHEET_NAMES.PRODUCT}」（请下载最新模板）`]);

    const parsed: ParsedRow[] = [];
    const missing: string[] = [];
    for (const s of sheets) {
      const r = parseSheet(s.sheet, s.rows, batch.storeId);
      if (r.ok) parsed.push(...r.rows);
      else missing.push(...r.missing);
    }
    if (missing.length > 0) return reject(deps, scope, batch.id, missing);

    const rows = await decideAll(deps, scope, parsed, todayShanghai(now));
    const counts = countActions(rows);
    await deps.db.$transaction(
      async (tx) => {
        for (let i = 0; i < rows.length; i += 1000) {
          await tx.costImportRow.createMany({ data: rows.slice(i, i + 1000).map((r) => toRowData(scope, batch.id, r)) });
        }
        const res = await tx.costImportBatch.updateMany({
          where: { tenantId: scope.tenantId, id: batch.id, status: 'PARSING' },
          data: { status: 'PREVIEW_READY', counts: { ...counts }, previewReadyAt: now, expiresAt: new Date(now.getTime() + PREVIEW_TTL_MS) },
        });
        if (res.count !== 1) throw new Error(`导入批次 ${batch.id} 状态已变化`);
      },
      { timeout: 120_000 },
    );
    log('info', 'costs.preview', { tenantId: scope.tenantId, batchId: batch.id, rowCount: rows.length, errorCount: counts.error });
    return 'PREVIEW_READY';
  } finally {
    await deps.incoming.remove(scope, batch.storeId, batch.id);
  }
}

async function decideAll(deps: CostDeps, scope: TenantScope, parsed: readonly ParsedRow[], today: string): Promise<PreviewRow[]> {
  const keys = parsed.flatMap((r) => (r.key ? [r.key] : []));
  const existing = await records.findByKeys(deps.db, scope, keys);
  const byKeyScope = new Map<string, ExistingRecord[]>();
  for (const e of existing) {
    const id = keyScopeId({ keyType: e.keyType, keyValue: e.keyValue, storeId: e.storeId });
    byKeyScope.set(id, [...(byKeyScope.get(id) ?? []), { id: e.id, version: e.version, unitCost: D(e.unitCost.toString()), effectiveFrom: ymd(e.effectiveFrom) }]);
  }
  const stores = await storeCount(deps, scope);
  return markDuplicates(parsed.map((r) => decideRow(r, r.key ? (byKeyScope.get(keyScopeId(r.key)) ?? []) : [], today, stores)));
}

function toRowData(scope: TenantScope, batchId: string, r: PreviewRow): Prisma.CostImportRowCreateManyInput {
  return {
    tenantId: scope.tenantId,
    batchId,
    sheet: r.sheet,
    rowNumber: r.rowNumber,
    keyType: r.key?.keyType ?? null,
    keyValue: r.key?.keyValue ?? null,
    storeId: r.key?.storeId ?? null,
    unitCost: r.unitCost?.toFixed(4) ?? null,
    effectiveFrom: r.resolvedFrom ? dateOf(r.resolvedFrom) : null,
    dateRule: r.dateRule,
    action: r.action,
    targetRecordId: r.targetRecordId,
    targetVersion: r.targetVersion,
    previousUnitCost: r.previousUnitCost?.toFixed(4) ?? null,
    errors: r.errors.map((e) => ({ ...e })),
    warnings: r.warnings.map((w) => ({ ...w })),
    productName: r.productName,
    skuSpec: r.skuSpec,
  };
}

async function reject(deps: CostDeps, scope: TenantScope, batchId: string, missing: string[]): Promise<string> {
  await deps.db.costImportBatch.updateMany({
    where: { tenantId: scope.tenantId, id: batchId, status: 'PARSING' },
    data: { status: 'FORMAT_REJECTED', missingColumns: missing },
  });
  return 'FORMAT_REJECTED';
}

/** 系统错误重试全部失败后（worker 的 failed 事件调用） */
export async function markImportFailed(deps: Pick<CostDeps, 'db'>, payload: ImportJobPayload): Promise<void> {
  await deps.db.costImportBatch.updateMany({
    where: { tenantId: payload.tenantId, id: payload.batchId, status: { in: ['PARSING', 'COMMITTING'] } },
    data: { status: 'FAILED' },
  });
}
