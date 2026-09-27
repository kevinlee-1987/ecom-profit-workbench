import { afterAll, describe, expect, it } from 'vitest';
import { todayShanghai } from '../../../src/costs/core/dates.js';
import { runCommit } from '../../../src/costs/jobs/commit.js';
import { expireImports } from '../../../src/costs/jobs/expire-imports.js';
import * as records from '../../../src/costs/repo/cost-record.repo.js';
import { cancelImport, confirmImport, getImport, listImportRows, uploadImport } from '../../../src/costs/services/import.service.js';
import { buildTemplate } from '../../../src/costs/services/template.service.js';
import { readXlsxSheet } from '../../../src/ingest/core/readers.js';
import { matchCost } from '../../../src/profit/core/match-cost.js';
import { parseCostRecord } from '../../../src/profit/core/schemas.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, confirmAndCommit, costXlsx, fileOf, makeCostEnv, saveTemp, seedOrders, uploadAndPreview, type CostEnv } from './helpers.js';

afterAll(closeShared);

const TODAY = todayShanghai();
const costs = (env: CostEnv) =>
  env.deps.db.costRecord.findMany({ where: { tenantId: env.tenantId }, orderBy: [{ keyType: 'asc' }, { keyValue: 'asc' }, { effectiveFrom: 'asc' }] });
const outbox = (env: CostEnv) => env.deps.db.outboxEvent.findMany({ where: { tenantId: env.tenantId } });
const view = (list: Awaited<ReturnType<typeof costs>>) =>
  list.map((c) => [c.keyType, c.keyValue, c.storeId === null ? '共用' : '本店', c.unitCost.toFixed(2), c.effectiveFrom.toISOString().slice(0, 10)]);

describe('Excel 模板批量导入（004 US1）', () => {
  it('US1-1：模板两页，预填商品名、规格、编码和当前成本；「按商品」页含没出过单的商品', async () => {
    const env = await makeCostEnv();
    const [s1] = env.stores;
    await seedOrders(env, s1, [
      { orderNo: 'O1', productId: 'P1', skuId: 'K1', merchantCode: 'MC-1', productName: '收纳盒', skuSpec: '大号' },
      { orderNo: 'O2', productId: 'P1', skuId: 'K2', productName: '收纳盒', skuSpec: '小号' },
    ]);
    await env.deps.db.productDaily.create({
      data: {
        tenantId: env.tenantId, storeId: s1, platform: 'PDD', productId: 'P9', bizDate: new Date('2026-09-19'), visitors: 10, orderBuyers: 0,
        paidBuyers: 0, paidUnits: 0, paidAmount: '0', sourceBatchId: 'x', sourceExportedAt: new Date(), ruleVersion: 'x',
      },
    });
    await records.create(env.deps.db, env.actor.scope, { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', storeId: null, unitCost: '20', effectiveFrom: '1970-01-01', actor: 'u1' });

    const path = await saveTemp(await buildTemplate(env.deps, env.actor.scope, s1, 'all'));
    expect(await readXlsxSheet(path, '按 SKU')).toEqual([
      ['商品名称', '规格', '商品ID', 'SKU ID', '商家编码', '适用范围', '单件成本', '生效日期'],
      ['收纳盒', '大号', 'P1', 'K1', 'MC-1', '全部店铺', '20', ''],
      ['收纳盒', '小号', 'P1', 'K2', '', '仅本店', '', ''],
    ]);
    expect(await readXlsxSheet(path, '按商品')).toEqual([
      ['商品名称', '商品ID', '单件成本', '生效日期'],
      ['收纳盒', 'P1', '', ''],
      ['', 'P9', '', ''],
    ]);
    expect(await readXlsxSheet(path, '填写说明')).not.toBeNull();
  });

  it('US1-2 到 US1-5、US1-7：预览不写数据；确认后按键和规则写入，发出一条 cost.changed，变更历史齐全', async () => {
    const env = await makeCostEnv();
    await records.create(env.deps.db, env.actor.scope, { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', storeId: null, unitCost: '20', effectiveFrom: '1970-01-01', actor: 'u1' });
    const before = await costs(env);

    const file = await costXlsx({
      sku: [
        ['收纳盒', '大号', 'P1', 'K1', 'MC-1', '全部店铺', '22', ''], // 已有成本、不填日期 → 今天调价
        ['收纳盒', '小号', 'P1', 'K2', '', '仅本店', '15元', ''], // 只有 SKU ID → 本店，从未录过 → 全部历史
        ['挂钩', '', 'P3', 'K3', 'MC-3', '仅本店', '8', '2026-09-01'], // 商家编码 + 仅本店，填了日期
        ['坏行', '', 'P4', 'K4', '', '仅本店', '-1', ''], // 出错
        ['空行', '', 'P5', 'K5', '', '仅本店', '', ''], // 成本为空，跳过
      ],
      product: [['收纳盒', 'P1', '12', '']],
    });
    const batchId = await uploadAndPreview(env, file);
    expect(await getImport(env.deps, env.actor.scope, batchId)).toMatchObject({
      status: 'PREVIEW_READY',
      counts: { new: 4, changed: 0, unchanged: 0, error: 1, warning: 1 },
    });
    expect(await costs(env)).toEqual(before); // 预览期间不写数据

    const rows = (await listImportRows(env.deps, env.actor.scope, batchId, null, 1)).items;
    expect(rows.map((r) => [r.sheet, r.rowNumber, r.action, r.keyType, r.dateRule, r.effectiveFrom])).toEqual([
      ['SKU', 2, 'NEW', 'MERCHANT_CODE', 'REPRICE_TODAY', TODAY],
      ['SKU', 3, 'NEW', 'SKU_ID', 'FIRST_ALL_HISTORY', '1970-01-01'],
      ['SKU', 4, 'NEW', 'MERCHANT_CODE', 'EXPLICIT', '2026-09-01'],
      ['SKU', 5, 'ERROR', 'SKU_ID', null, null],
      ['PRODUCT', 2, 'NEW', 'PRODUCT_ID', 'FIRST_ALL_HISTORY', '1970-01-01'],
    ]);
    expect(rows[0]?.warnings).toEqual([{ code: 'AFFECTS_STORES', n: 3, message: '这是多店共用成本，将影响 3 个店铺' }]);
    expect(rows[3]?.errors).toEqual([{ field: '单件成本', code: 'COST_NEGATIVE', message: '第 5 行『单件成本』：不能为负数' }]);

    expect(await confirmAndCommit(env, batchId)).toBe('COMMITTED');
    expect(view(await costs(env))).toEqual([
      ['MERCHANT_CODE', 'MC-1', '共用', '20.00', '1970-01-01'],
      ['MERCHANT_CODE', 'MC-1', '共用', '22.00', TODAY],
      ['MERCHANT_CODE', 'MC-3', '本店', '8.00', '2026-09-01'],
      ['SKU_ID', 'K2', '本店', '15.00', '1970-01-01'],
      ['PRODUCT_ID', 'P1', '本店', '12.00', '1970-01-01'],
    ]);
    const events = await outbox(env);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'cost.changed', payload: { tenantId: env.tenantId, effectiveFrom: '1970-01-01' } });
    expect((events[0]?.payload as { keys: unknown[] }).keys).toHaveLength(4);
    const logs = await env.deps.db.costChangeLog.findMany({ where: { tenantId: env.tenantId, importBatchId: batchId } });
    expect(logs.map((l) => [l.action, l.source])).toEqual(Array(4).fill(['CREATE', 'IMPORT']));
    expect(await getImport(env.deps, env.actor.scope, batchId)).toMatchObject({ status: 'COMMITTED' });
  });

  it('把同一个文件原样再上传：全部 UNCHANGED，确认后不新增记录、不发事件', async () => {
    const env = await makeCostEnv();
    const file = await costXlsx({ sku: [['', '', 'P1', 'K1', 'MC-1', '全部店铺', '22', ''], ['', '', 'P1', 'K2', '', '仅本店', '15', '2026-09-01']] });
    await confirmAndCommit(env, await uploadAndPreview(env, file));
    const n = (await costs(env)).length;
    const again = await uploadAndPreview(env, file);
    expect((await getImport(env.deps, env.actor.scope, again)).counts).toEqual({ new: 0, changed: 0, unchanged: 2, error: 0, warning: 0 });
    await confirmAndCommit(env, again);
    expect(await costs(env)).toHaveLength(n);
    expect(await outbox(env)).toHaveLength(1);
  });

  it('填了已有记录的日期、成本不同 → 预览为变更（带原成本），确认后修正那条记录', async () => {
    const env = await makeCostEnv();
    const r = await records.create(env.deps.db, env.actor.scope, { keyType: 'SKU_ID', keyValue: 'K1', storeId: env.stores[0], unitCost: '10', effectiveFrom: '2026-09-01', actor: 'u1' });
    const batchId = await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '11', '2026-09-01']] }));
    const [row] = (await listImportRows(env.deps, env.actor.scope, batchId, 'CHANGED', 1)).items;
    expect(row).toMatchObject({ previousUnitCost: '10.0000', unitCost: '11.0000' });
    await confirmAndCommit(env, batchId);
    expect(await records.get(env.deps.db, env.actor.scope, r.id)).toMatchObject({ version: 2 });
    expect((await outbox(env))[0]?.payload).toMatchObject({ effectiveFrom: '2026-09-01', storeId: env.stores[0] });
  });

  it('research R2：预览之后目标记录被他人修改 → STALE，不写入任何数据', async () => {
    const env = await makeCostEnv();
    const r = await records.create(env.deps.db, env.actor.scope, { keyType: 'SKU_ID', keyValue: 'K1', storeId: env.stores[0], unitCost: '10', effectiveFrom: '2026-09-01', actor: 'u1' });
    const batchId = await uploadAndPreview(
      env,
      await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '11', '2026-09-01'], ['', '', 'P2', 'K2', '', '仅本店', '5', '']] }),
    );
    await records.update(env.deps.db, env.actor.scope, r.id, { unitCost: '12', actor: 'u2' }, 1);
    expect(await confirmAndCommit(env, batchId)).toBe('STALE');
    expect(view(await costs(env))).toEqual([['SKU_ID', 'K1', '本店', '12.00', '2026-09-01']]);
    expect(await outbox(env)).toEqual([]);
  });

  it('预览之后同键同范围同日期被他人新建 → STALE', async () => {
    const env = await makeCostEnv();
    const batchId = await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '11', '2026-09-01']] }));
    await records.create(env.deps.db, env.actor.scope, { keyType: 'SKU_ID', keyValue: 'K1', storeId: env.stores[0], unitCost: '9', effectiveFrom: '2026-09-01', actor: 'u2' });
    expect(await confirmAndCommit(env, batchId)).toBe('STALE');
    expect(view(await costs(env))).toEqual([['SKU_ID', 'K1', '本店', '9.00', '2026-09-01']]);
  });

  it('US1-6：商品级成本对没有自己成本的 SKU 生效；SKU 单独设置后改用自己的（005 matchCost）', async () => {
    const env = await makeCostEnv();
    const [s1] = env.stores;
    await confirmAndCommit(env, await uploadAndPreview(env, await costXlsx({ product: [['', 'P1', '15', '']] })));
    const input = async () => (await costs(env)).map((c) => parseCostRecord({ ...c, unitCost: c.unitCost.toString() }));
    const order = (skuId: string) => ({ storeId: s1, merchantCode: null, skuId, productId: 'P1', orderedAt: new Date('2026-09-19T02:00:00Z') });
    for (const k of ['K1', 'K2', 'K3']) expect(matchCost(order(k), await input())?.unitCost.toString()).toBe('15');
    await confirmAndCommit(env, await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K2', '', '仅本店', '18', '']] })));
    expect(matchCost(order('K2'), await input())?.unitCost.toString()).toBe('18');
    expect(matchCost(order('K1'), await input())?.unitCost.toString()).toBe('15');
  });

  it('格式不符：两页都没有、或缺必需列 → FORMAT_REJECTED，列出缺少的列', async () => {
    const env = await makeCostEnv();
    const none = await uploadAndPreview(env, await costXlsx({}));
    expect(await getImport(env.deps, env.actor.scope, none)).toMatchObject({ status: 'FORMAT_REJECTED', missingColumns: ['工作表「按 SKU」或「按商品」（请下载最新模板）'] });

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('按 SKU').addRow(['SKU ID', '单件成本']);
    const missingCols = await uploadAndPreview(env, Buffer.from(await wb.xlsx.writeBuffer()));
    expect(await getImport(env.deps, env.actor.scope, missingCols)).toMatchObject({
      status: 'FORMAT_REJECTED',
      missingColumns: ['按 SKU：商家编码', '按 SKU：适用范围'],
    });
  });

  it('CSV：必须带 sheet 参数；按指定的页解析（GBK 等编码由读取器识别）', async () => {
    const env = await makeCostEnv();
    const csv = Buffer.from('商品ID,单件成本,生效日期\nP1,9.9,2026-09-01\n', 'utf8');
    await expect(uploadImport(env.deps, env.actor, { storeId: env.stores[0] }, fileOf(csv, 'c.csv'))).rejects.toMatchObject({ status: 400 });
    const batchId = await uploadAndPreview(env, csv, { sheet: 'PRODUCT' }, 'c.csv');
    expect((await getImport(env.deps, env.actor.scope, batchId)).counts).toMatchObject({ new: 1 });
  });

  it('过期的批次确认返回 410；过期清理删除预览行；取消后不能再确认', async () => {
    const env = await makeCostEnv();
    const old = new Date(Date.now() - 25 * 3600_000);
    const batchId = await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '1', '']] }), {}, 'cost.xlsx', old);
    await expect(confirmImport(env.deps, env.actor, batchId, { mode: 'ALL_VALID_ROWS' })).rejects.toMatchObject({ status: 410, code: 'EXPIRED' });
    expect(await expireImports(env.deps.db)).toBeGreaterThanOrEqual(1);
    expect(await getImport(env.deps, env.actor.scope, batchId)).toMatchObject({ status: 'EXPIRED' });
    expect((await listImportRows(env.deps, env.actor.scope, batchId, null, 1)).total).toBe(0);
    await expect(confirmImport(env.deps, env.actor, batchId, { mode: 'ALL_VALID_ROWS' })).rejects.toMatchObject({ status: 410 });

    const b2 = await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '1', '']] }));
    await cancelImport(env.deps, env.actor, b2);
    await expect(confirmImport(env.deps, env.actor, b2, { mode: 'ALL_VALID_ROWS' })).rejects.toMatchObject({ status: 409 });
    expect(await runCommit(env.deps, { tenantId: env.tenantId, batchId: b2 })).toBe('CANCELLED');
  });

  it('上传限制：每小时次数超限 429；超过大小 413；不支持的文件 400', async () => {
    const env = await makeCostEnv({ importsPerHour: 1 });
    const file = await costXlsx({ sku: [] });
    await uploadImport(env.deps, env.actor, { storeId: env.stores[0] }, fileOf(file));
    await expect(uploadImport(env.deps, env.actor, { storeId: env.stores[0] }, fileOf(file))).rejects.toMatchObject({ status: 429 });

    const small = await makeCostEnv();
    small.deps.maxImportBytes = 10;
    await expect(uploadImport(small.deps, small.actor, { storeId: small.stores[0] }, fileOf(file))).rejects.toMatchObject({ status: 413 });
    await expect(uploadImport(small.deps, small.actor, { storeId: small.stores[0] }, fileOf(file, 'a.pdf'))).rejects.toMatchObject({ status: 400 });
  });

  it('跨租户：其他租户查不到批次和预览行、不能上传到别人的店铺、不能确认别人的批次', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    const batchId = await uploadAndPreview(a, await costXlsx({ sku: [['', '', 'P1', 'K1', '', '仅本店', '1', '']] }));
    const bScope = tenantScope(b.tenantId);
    await expect(getImport(b.deps, bScope, batchId)).rejects.toMatchObject({ status: 404 });
    await expect(listImportRows(b.deps, bScope, batchId, null, 1)).rejects.toMatchObject({ status: 404 });
    await expect(confirmImport(b.deps, b.actor, batchId, { mode: 'ALL_VALID_ROWS' })).rejects.toMatchObject({ status: 404 });
    await expect(uploadImport(b.deps, b.actor, { storeId: a.stores[0] }, fileOf(await costXlsx({ sku: [] })))).rejects.toMatchObject({ status: 404 });
    await expect(buildTemplate(b.deps, bScope, a.stores[0], 'all')).rejects.toMatchObject({ status: 404 });
  });
});
