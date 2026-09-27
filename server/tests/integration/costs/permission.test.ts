import { afterAll, describe, expect, it } from 'vitest';
import * as records from '../../../src/costs/repo/cost-record.repo.js';
import { correct, history, impact, listRecords, removeRecord, reprice } from '../../../src/costs/services/cost-record.service.js';
import { cancelImport, confirmImport, uploadImport } from '../../../src/costs/services/import.service.js';
import { listMissing } from '../../../src/costs/services/missing.service.js';
import { deleteProduct, getSellerFee, putProduct, putStoreDefault } from '../../../src/costs/services/seller-fee.service.js';
import { buildTemplate } from '../../../src/costs/services/template.service.js';
import { closeShared, costXlsx, fileOf, makeCostEnv } from './helpers.js';

afterAll(closeShared);

describe('没有管理成本权限的成员（004 T043，FR-020）', () => {
  it('所有写接口 403，读接口正常', async () => {
    const env = await makeCostEnv({ deny: true });
    const [s1] = env.stores;
    const r = await records.create(env.deps.db, env.actor.scope, { keyType: 'SKU_ID', keyValue: 'K1', storeId: s1, unitCost: '10', effectiveFrom: '2026-09-01', actor: 'admin' });
    const batch = await env.deps.db.costImportBatch.create({
      data: { tenantId: env.tenantId, storeId: s1, fileName: 'x.xlsx', fileSize: 1, status: 'PREVIEW_READY', createdBy: 'admin', expiresAt: new Date(Date.now() + 3600_000) },
    });
    const forbidden = { status: 403, code: 'FORBIDDEN' };
    await expect(uploadImport(env.deps, env.actor, { storeId: s1 }, fileOf(await costXlsx({ sku: [] })))).rejects.toMatchObject(forbidden);
    await expect(confirmImport(env.deps, env.actor, batch.id, { mode: 'ALL_VALID_ROWS' })).rejects.toMatchObject(forbidden);
    await expect(cancelImport(env.deps, env.actor, batch.id)).rejects.toMatchObject(forbidden);
    await expect(reprice(env.deps, env.actor, { keyType: 'SKU_ID', keyValue: 'K1', storeId: s1, unitCost: '1', effectiveFrom: '2026-10-01' })).rejects.toMatchObject(forbidden);
    await expect(correct(env.deps, env.actor, r.id, { unitCost: '1', expectedVersion: 1 })).rejects.toMatchObject(forbidden);
    await expect(removeRecord(env.deps, env.actor, r.id, 1)).rejects.toMatchObject(forbidden);
    const fee = { storeId: s1, waybillPerOrder: '1', packagingPerUnit: '1', returnRecoveryRatio: '1', effectiveFrom: '1970-01-01' };
    await expect(putStoreDefault(env.deps, env.actor, fee)).rejects.toMatchObject(forbidden);
    await expect(putProduct(env.deps, env.actor, 'P1', fee)).rejects.toMatchObject(forbidden);
    await expect(deleteProduct(env.deps, env.actor, 'P1', s1, 1)).rejects.toMatchObject(forbidden);

    await expect(listRecords(env.deps, env.actor.scope, { storeId: s1 })).resolves.toMatchObject({ total: 1 });
    await expect(history(env.deps, env.actor.scope, r.id)).resolves.toBeTruthy();
    await expect(impact(env.deps, env.actor.scope, r.id)).resolves.toBeTruthy();
    await expect(getSellerFee(env.deps, env.actor.scope, s1)).resolves.toMatchObject({ configured: false });
    await expect(listMissing(env.deps, env.actor.scope, s1)).resolves.toEqual({ items: [] });
    await expect(buildTemplate(env.deps, env.actor.scope, s1, 'all')).resolves.toBeInstanceOf(Buffer);
    expect((await records.get(env.deps.db, env.actor.scope, r.id))?.version).toBe(1);
  });
});
