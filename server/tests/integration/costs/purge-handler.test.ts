import { afterAll, describe, expect, it } from 'vitest';
import { handleCostStorePurge, handleCostTenantPurge } from '../../../src/costs/jobs/purge-handler.js';
import { reprice } from '../../../src/costs/services/cost-record.service.js';
import { putStoreDefault } from '../../../src/costs/services/seller-fee.service.js';
import type { PurgeAcker } from '../../../src/shared/purge-ack.js';
import { closeShared, costXlsx, makeCostEnv, seedOrders, uploadAndPreview, type CostEnv } from './helpers.js';

afterAll(closeShared);

class RecordingAcker implements PurgeAcker {
  acks: Array<[string, string | null, string]> = [];
  async purgeAck(tenantId: string, storeId: string | null, module: string): Promise<void> {
    this.acks.push([tenantId, storeId, module]);
  }
}

async function seed(env: CostEnv) {
  const [s1, s2] = env.stores;
  await reprice(env.deps, env.actor, { keyType: 'SKU_ID', keyValue: 'K1', storeId: s1, unitCost: '10', effectiveFrom: '2026-09-01' });
  await reprice(env.deps, env.actor, { keyType: 'SKU_ID', keyValue: 'K1', storeId: s2, unitCost: '11', effectiveFrom: '2026-09-01' });
  await reprice(env.deps, env.actor, { keyType: 'MERCHANT_CODE', keyValue: 'MC', unitCost: '30', effectiveFrom: '1970-01-01' });
  await putStoreDefault(env.deps, env.actor, { storeId: s1, waybillPerOrder: '2', packagingPerUnit: '1', returnRecoveryRatio: '1', effectiveFrom: '1970-01-01' });
  await seedOrders(env, s1, [{ orderNo: `O-${env.tenantId}`, productId: 'P1', skuId: 'K1' }]);
  await uploadAndPreview(env, await costXlsx({ sku: [['', '', 'P1', 'K9', '', '仅本店', '1', '']] }));
}

async function counts(env: CostEnv, storeId?: string) {
  const w = { tenantId: env.tenantId, ...(storeId ? { storeId } : {}) };
  return {
    costs: await env.deps.db.costRecord.count({ where: w }),
    fees: await env.deps.db.sellerFeeConfig.count({ where: w }),
    catalog: await env.deps.db.skuCatalog.count({ where: w }),
    batches: await env.deps.db.costImportBatch.count({ where: w }),
  };
}

describe('store.purge / tenant.purge（004 T048）', () => {
  it('store.purge：只删该店铺的店铺级数据，共用成本和其他店铺保留；重复投递安全；不影响其他租户', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await seed(a);
    await seed(b);
    const acker = new RecordingAcker();
    const payload = { tenantId: a.tenantId, storeId: a.stores[0] };
    await handleCostStorePurge(a.deps, acker, payload);
    await handleCostStorePurge(a.deps, acker, payload);
    expect(await counts(a, a.stores[0])).toEqual({ costs: 0, fees: 0, catalog: 0, batches: 0 });
    expect(await counts(a)).toMatchObject({ costs: 2 }); // 店铺 2 的记录 + 共用记录
    expect(await a.deps.db.costImportRow.count({ where: { tenantId: a.tenantId } })).toBe(0);
    expect(await counts(b)).toEqual({ costs: 3, fees: 1, catalog: 1, batches: 1 });
    expect(acker.acks).toEqual([
      [a.tenantId, a.stores[0], 'costs'],
      [a.tenantId, a.stores[0], 'costs'],
    ]);
  });

  it('tenant.purge：删除共用成本、变更历史和 outbox；用别的租户名义 purge 不会删到这里', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await seed(a);
    await handleCostStorePurge(b.deps, new RecordingAcker(), { tenantId: b.tenantId, storeId: a.stores[0] });
    expect(await counts(a)).toEqual({ costs: 3, fees: 1, catalog: 1, batches: 1 });

    const acker = new RecordingAcker();
    await handleCostTenantPurge(a.deps, acker, { tenantId: a.tenantId });
    expect(await counts(a)).toEqual({ costs: 0, fees: 0, catalog: 0, batches: 0 });
    expect(await a.deps.db.costChangeLog.count({ where: { tenantId: a.tenantId } })).toBe(0);
    expect(await a.deps.db.outboxEvent.count({ where: { tenantId: a.tenantId } })).toBe(0);
    expect(acker.acks).toEqual([[a.tenantId, null, 'costs']]);
  });
});
