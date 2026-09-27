import { afterAll, describe, expect, it } from 'vitest';
import * as records from '../../../src/costs/repo/cost-record.repo.js';
import { correct, history, listRecords, removeRecord, reprice } from '../../../src/costs/services/cost-record.service.js';
import { getImport } from '../../../src/costs/services/import.service.js';
import { getSellerFee } from '../../../src/costs/services/seller-fee.service.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, costXlsx, makeCostEnv, uploadAndPreview } from './helpers.js';

afterAll(closeShared);

describe('成本表的租户隔离（004 T014，宪章原则 II）', () => {
  it('租户 B 读写租户 A 的成本记录、导入批次、费用配置都是 404', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    const r = await reprice(a.deps, a.actor, { keyType: 'SKU_ID', keyValue: 'K1', storeId: a.stores[0], unitCost: '10', effectiveFrom: '2026-09-01' });
    const batchId = await uploadAndPreview(a, await costXlsx({ sku: [['', '', 'P1', 'K2', '', '仅本店', '1', '']] }));
    const bScope = tenantScope(b.tenantId);
    await expect(history(b.deps, bScope, r.id)).rejects.toMatchObject({ status: 404 });
    await expect(correct(b.deps, b.actor, r.id, { unitCost: '1', expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(removeRecord(b.deps, b.actor, r.id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(getImport(b.deps, bScope, batchId)).rejects.toMatchObject({ status: 404 });
    await expect(getSellerFee(b.deps, bScope, a.stores[0])).rejects.toMatchObject({ status: 404 });
  });

  it('租户 A 的共用成本不会被租户 B 查到或匹配到（相同的商家编码）', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await reprice(a.deps, a.actor, { keyType: 'MERCHANT_CODE', keyValue: 'SAME-MC', unitCost: '30', effectiveFrom: '1970-01-01' });
    expect(await records.findByKeys(b.deps.db, tenantScope(b.tenantId), [{ keyType: 'MERCHANT_CODE', keyValue: 'SAME-MC' }])).toEqual([]);
    expect((await listRecords(b.deps, tenantScope(b.tenantId), { storeId: b.stores[0] })).items).toEqual([]);
  });

  it('用其他租户的 storeId 创建 SKU 键记录会被拒绝，不写入', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await expect(reprice(b.deps, b.actor, { keyType: 'SKU_ID', keyValue: 'K1', storeId: a.stores[0], unitCost: '1', effectiveFrom: '2026-09-01' })).rejects.toMatchObject({
      status: 404,
    });
    expect(await b.deps.db.costRecord.count({ where: { tenantId: b.tenantId } })).toBe(0);
  });
});
