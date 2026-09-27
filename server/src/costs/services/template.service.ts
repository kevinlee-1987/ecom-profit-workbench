import ExcelJS from 'exceljs';
import type { CostRecord } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http-error.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { todayShanghai, ymd } from '../core/dates.js';
import { SCOPE_ALL, SCOPE_STORE } from '../core/key.js';
import { COL, GUIDE_TEXT, SHEET_COLUMNS, SHEET_GUIDE, SHEET_NAMES } from '../core/template-columns.js';
import type { CostDeps } from '../deps.js';
import * as records from '../repo/cost-record.repo.js';
import { assertStore } from './common.js';

interface SkuLine {
  productId: string;
  skuId: string;
  merchantCode: string | null;
  productName: string | null;
  skuSpec: string | null;
}

/** 某个键在某个范围下、今天生效的成本 */
function currentCost(list: readonly CostRecord[], storeId: string | null, today: string): CostRecord | null {
  let best: CostRecord | null = null;
  for (const r of list) {
    if (r.storeId !== storeId || ymd(r.effectiveFrom) > today) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
  }
  return best;
}

/**
 * 生成成本模板 xlsx（004 T018，contracts/template-format.md）：
 * - 「按 SKU」页预填 SkuCatalog 中的 SKU，「单件成本」填当前生效成本；有商家编码的行「适用范围」下拉可选，默认「全部店铺」
 *   （本店已有单独成本时默认「仅本店」），没有商家编码的行固定「仅本店」
 * - 「按商品」页：SkuCatalog 与 ProductDaily 中商品的并集，预填当前的商品级成本
 * - source=missing：只包含缺成本的 SKU（US3），「按商品」页只留表头
 */
export async function buildTemplate(deps: CostDeps, scope: TenantScope, storeId: string, source: string, now: Date = new Date()): Promise<Buffer> {
  await assertStore(deps, scope, storeId);
  if (source !== 'all' && source !== 'missing') throw new HttpError(400, 'VALIDATION', 'source 只能是 all 或 missing');
  const today = todayShanghai(now);

  let skus: SkuLine[];
  let products: Array<{ productId: string; productName: string | null }>;
  if (source === 'missing') {
    skus = (await deps.missing.missingCostSkus(scope, storeId)).map((m) => ({ ...m }));
    products = [];
  } else {
    skus = await deps.db.skuCatalog.findMany({
      where: { tenantId: scope.tenantId, storeId },
      orderBy: [{ productId: 'asc' }, { skuId: 'asc' }],
      select: { productId: true, skuId: true, merchantCode: true, productName: true, skuSpec: true },
    });
    const names = new Map<string, string | null>();
    for (const s of skus) if (!names.has(s.productId) || !names.get(s.productId)) names.set(s.productId, s.productName);
    const daily = await deps.db.productDaily.findMany({
      where: { tenantId: scope.tenantId, storeId },
      distinct: ['productId'],
      select: { productId: true },
    });
    for (const d of daily) if (!names.has(d.productId)) names.set(d.productId, null);
    products = [...names.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([productId, productName]) => ({ productId, productName }));
  }

  const keys = [
    ...skus.flatMap((s) => [
      ...(s.merchantCode ? [{ keyType: 'MERCHANT_CODE' as const, keyValue: s.merchantCode }] : []),
      { keyType: 'SKU_ID' as const, keyValue: s.skuId },
    ]),
    ...products.map((p) => ({ keyType: 'PRODUCT_ID' as const, keyValue: p.productId })),
  ];
  const existing = await records.findByKeys(deps.db, scope, keys);
  const byKey = new Map<string, CostRecord[]>();
  for (const r of existing) byKey.set(`${r.keyType}|${r.keyValue}`, [...(byKey.get(`${r.keyType}|${r.keyValue}`) ?? []), r]);

  const wb = new ExcelJS.Workbook();
  const guide = wb.addWorksheet(SHEET_GUIDE);
  guide.getColumn(1).width = 120;
  for (const line of GUIDE_TEXT) guide.addRow([line]);

  const skuSheet = wb.addWorksheet(SHEET_NAMES.SKU);
  skuSheet.addRow(SHEET_COLUMNS.SKU.map((c) => COL[c]));
  skuSheet.getRow(1).font = { bold: true };
  SHEET_COLUMNS.SKU.forEach((_, i) => (skuSheet.getColumn(i + 1).width = i === 0 ? 30 : 16));
  for (const s of skus) {
    let scopeLabel = SCOPE_STORE;
    let cost: CostRecord | null;
    if (s.merchantCode) {
      const list = byKey.get(`MERCHANT_CODE|${s.merchantCode}`) ?? [];
      const own = currentCost(list, storeId, today);
      scopeLabel = own ? SCOPE_STORE : SCOPE_ALL;
      cost = own ?? currentCost(list, null, today);
    } else {
      cost = currentCost(byKey.get(`SKU_ID|${s.skuId}`) ?? [], storeId, today);
    }
    const row = skuSheet.addRow([s.productName ?? '', s.skuSpec ?? '', s.productId, s.skuId, s.merchantCode ?? '', scopeLabel, cost ? Number(cost.unitCost.toFixed(4)) : '', '']);
    row.getCell(6).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: [s.merchantCode ? `"${SCOPE_ALL},${SCOPE_STORE}"` : `"${SCOPE_STORE}"`],
      showErrorMessage: true,
      errorTitle: '适用范围',
      error: s.merchantCode ? '请选择「全部店铺」或「仅本店」' : '没有商家编码的行只能选「仅本店」',
    };
  }

  const productSheet = wb.addWorksheet(SHEET_NAMES.PRODUCT);
  productSheet.addRow(SHEET_COLUMNS.PRODUCT.map((c) => COL[c]));
  productSheet.getRow(1).font = { bold: true };
  SHEET_COLUMNS.PRODUCT.forEach((_, i) => (productSheet.getColumn(i + 1).width = i === 0 ? 30 : 16));
  for (const p of products) {
    const cost = currentCost(byKey.get(`PRODUCT_ID|${p.productId}`) ?? [], storeId, today);
    productSheet.addRow([p.productName ?? '', p.productId, cost ? Number(cost.unitCost.toFixed(4)) : '', '']);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
