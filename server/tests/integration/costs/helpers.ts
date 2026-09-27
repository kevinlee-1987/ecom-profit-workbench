import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { refreshCatalog } from '../../../src/costs/jobs/catalog-refresh.js';
import { runCommit } from '../../../src/costs/jobs/commit.js';
import { runPreview } from '../../../src/costs/jobs/preview.js';
import type { CostDeps, MissingCostSku } from '../../../src/costs/deps.js';
import { confirmImport, uploadImport } from '../../../src/costs/services/import.service.js';
import type { Actor } from '../../../src/costs/services/common.js';
import { COL, SHEET_COLUMNS, SHEET_NAMES } from '../../../src/costs/core/template-columns.js';
import { Incoming } from '../../../src/shared/incoming.js';
import { DenyAllPermissionChecker, type PermissionChecker } from '../../../src/shared/permission.js';
import { InMemoryStoreBindingLookup } from '../../../src/shared/tenancy/store-lookup.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { sharedClients } from '../ingest/helpers.js';

export { closeShared } from '../ingest/helpers.js';

class TestAllow implements PermissionChecker {
  async canManageCosts(): Promise<boolean> {
    return true;
  }
}

export interface CostEnv {
  deps: CostDeps;
  tenantId: string;
  /** 该租户的 3 家店 */
  stores: [string, string, string];
  actor: Actor;
  enqueued: Array<{ name: string; data: Record<string, unknown>; jobId: string }>;
  missing: MissingCostSku[];
}

export async function makeCostEnv(opts: { deny?: boolean; importsPerHour?: number } = {}): Promise<CostEnv> {
  const { db, redis } = sharedClients();
  const tenantId = `t${randomUUID().replaceAll('-', '')}`;
  const stores = [0, 1, 2].map(() => `s${randomUUID().replaceAll('-', '').slice(0, 12)}`) as [string, string, string];
  const lookup = new InMemoryStoreBindingLookup(
    stores.map((storeId, i) => ({ storeId, tenantId, platform: 'PDD', platformStoreId: `PDD${i}`, status: 'ACTIVE' as const, syncEnabled: true })),
  );
  const enqueued: CostEnv['enqueued'] = [];
  const env: CostEnv = {
    tenantId,
    stores,
    actor: { scope: tenantScope(tenantId), userId: 'u1' },
    enqueued,
    missing: [],
    deps: undefined as unknown as CostDeps,
  };
  env.deps = {
    db,
    redis,
    incoming: new Incoming(await mkdtemp(join(tmpdir(), 'cost-incoming-'))),
    queue: {
      add: async (name, data, o) => {
        enqueued.push({ name, data, jobId: o.jobId });
      },
    },
    stores: lookup,
    permissions: opts.deny ? new DenyAllPermissionChecker() : new TestAllow(),
    missing: { missingCostSkus: async () => env.missing },
    maxImportBytes: 10 * 1024 * 1024,
    importsPerHour: opts.importsPerHour ?? 1000,
  };
  return env;
}

/** 生成成本模板格式的 xlsx；传入的行按 SHEET_COLUMNS 的列顺序 */
export async function costXlsx(pages: { sku?: Array<Array<string | number>>; product?: Array<Array<string | number>> }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('填写说明').addRow(['说明']);
  if (pages.sku) {
    const ws = wb.addWorksheet(SHEET_NAMES.SKU);
    ws.addRow(SHEET_COLUMNS.SKU.map((c) => COL[c]));
    for (const r of pages.sku) ws.addRow(r);
  }
  if (pages.product) {
    const ws = wb.addWorksheet(SHEET_NAMES.PRODUCT);
    ws.addRow(SHEET_COLUMNS.PRODUCT.map((c) => COL[c]));
    for (const r of pages.product) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const fileOf = (content: Buffer, name = 'cost.xlsx') => ({ name, stream: Readable.from([content]) });

/** 上传并执行预览任务，返回批次号 */
export async function uploadAndPreview(env: CostEnv, content: Buffer, fields: Record<string, string> = {}, name = 'cost.xlsx', now?: Date): Promise<string> {
  const { batchId } = await uploadImport(env.deps, env.actor, { storeId: env.stores[0], ...fields }, fileOf(content, name));
  await runPreview(env.deps, { tenantId: env.tenantId, batchId }, now);
  return batchId;
}

export async function confirmAndCommit(env: CostEnv, batchId: string): Promise<string> {
  await confirmImport(env.deps, env.actor, batchId, { mode: 'ALL_VALID_ROWS' });
  return runCommit(env.deps, { tenantId: env.tenantId, batchId });
}

/** 灌入订单并刷新 SKU 目录 */
export async function seedOrders(
  env: CostEnv,
  storeId: string,
  orders: Array<{ orderNo: string; productId: string; skuId: string; merchantCode?: string; productName?: string; skuSpec?: string; at?: string }>,
): Promise<void> {
  await env.deps.db.order.createMany({
    data: orders.map((o) => ({
      tenantId: env.tenantId,
      storeId,
      platform: 'PDD',
      orderNo: o.orderNo,
      orderedAt: new Date(o.at ?? '2026-09-19T02:00:00Z'),
      productId: o.productId,
      skuId: o.skuId,
      merchantCode: o.merchantCode ?? null,
      productName: o.productName ?? null,
      skuSpec: o.skuSpec ?? null,
      quantity: 1,
      sellerIncome: '39.9',
      province: '浙江省',
      rawStatus: '待发货',
      bizDate: new Date(`${(o.at ?? '2026-09-19T02:00:00Z').slice(0, 10)}T00:00:00Z`),
      sourceBatchId: 'seed',
      sourceExportedAt: new Date(),
      ruleVersion: 'seed',
    })),
  });
  await refreshCatalog(env.deps.db, { tenantId: env.tenantId, storeId, kind: 'ORDER', dateFrom: '2020-01-01', dateTo: '2030-12-31' });
}

export async function saveTemp(buf: Buffer, name = 'template.xlsx'): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'cost-tpl-')), name);
  await writeFile(path, buf);
  return path;
}
