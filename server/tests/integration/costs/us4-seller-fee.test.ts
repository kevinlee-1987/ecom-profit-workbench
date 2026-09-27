import { afterAll, describe, expect, it } from 'vitest';
import { deleteProduct, getSellerFee, putProduct, putStoreDefault } from '../../../src/costs/services/seller-fee.service.js';
import { getSellerFeeStatus } from '../../../src/costs/services/seller-fee-status.js';
import { parseSellerFeeRow } from '../../../src/profit/core/schemas.js';
import { resolveSellerFee } from '../../../src/profit/core/seller-fee.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, makeCostEnv, type CostEnv } from './helpers.js';

afterAll(closeShared);

const events = async (env: CostEnv) =>
  (await env.deps.db.outboxEvent.findMany({ where: { tenantId: env.tenantId, type: 'config.changed' }, orderBy: { createdAt: 'asc' } })).map((e) => e.payload as Record<string, unknown>);
const resolved = async (env: CostEnv, productId: string, at = '2026-09-19T04:00:00Z') => {
  const rows = (await env.deps.db.sellerFeeConfig.findMany({ where: { tenantId: env.tenantId, storeId: env.stores[0] } })).map((r) =>
    parseSellerFeeRow({
      ...r,
      waybillPerOrder: r.waybillPerOrder?.toString() ?? null,
      packagingPerUnit: r.packagingPerUnit?.toString() ?? null,
      returnRecoveryRatio: r.returnRecoveryRatio?.toString() ?? null,
    }),
  );
  return resolveSellerFee({ rows }, productId, new Date(at));
};
const base = (env: CostEnv) => ({ storeId: env.stores[0], effectiveFrom: '1970-01-01' });

describe('面单、包材、退货可回收比例（004 US4）', () => {
  it('US4-1：没有配置时 configured = false；填好店铺默认值后为 true', async () => {
    const env = await makeCostEnv();
    const s1 = env.stores[0];
    expect(await getSellerFeeStatus(env.deps, env.actor.scope, s1)).toEqual({ configured: false });
    expect(await getSellerFee(env.deps, env.actor.scope, s1)).toMatchObject({ configured: false, storeDefault: null, overrides: [] });
    await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '0.8' });
    expect(await getSellerFeeStatus(env.deps, env.actor.scope, s1)).toEqual({ configured: true });
    expect((await getSellerFee(env.deps, env.actor.scope, s1)).storeDefault).toMatchObject({ waybillPerOrder: '2.8000', returnRecoveryRatio: '0.8000' });
  });

  it('US4-2：店铺默认 2.8，某商品覆盖只填面单 6 → 该商品面单 6、其他字段回退店铺默认；其他商品 2.8', async () => {
    const env = await makeCostEnv();
    await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '0.8' });
    await putProduct(env.deps, env.actor, 'BIG', { ...base(env), waybillPerOrder: '6' });
    const big = await resolved(env, 'BIG');
    expect([big.waybillPerOrder.value.toString(), big.waybillPerOrder.scope, big.packagingPerUnit.value.toString(), big.packagingPerUnit.scope]).toEqual(['6', 'PRODUCT', '0.5', 'STORE']);
    expect((await resolved(env, 'OTHER')).waybillPerOrder.value.toString()).toBe('2.8');
    expect((await events(env)).at(-1)).toEqual({ tenantId: env.tenantId, storeId: env.stores[0], what: 'SELLER_FEE', productId: 'BIG', effectiveFrom: '1970-01-01', fields: ['waybill'] });
    expect((await getSellerFee(env.deps, env.actor.scope, env.stores[0])).overrides).toMatchObject([{ productId: 'BIG', waybillPerOrder: '6.0000', packagingPerUnit: null }]);
  });

  it('US4-3：只改可回收比例（新生效日期）→ 新增一行、其余字段沿用、事件 fields 只有 returnRecovery', async () => {
    const env = await makeCostEnv();
    await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '1' });
    await putStoreDefault(env.deps, env.actor, { storeId: env.stores[0], effectiveFrom: '2026-09-10', returnRecoveryRatio: '0.8' });
    expect((await events(env)).at(-1)).toMatchObject({ effectiveFrom: '2026-09-10', fields: ['returnRecovery'] });
    const later = await resolved(env, 'X', '2026-09-12T04:00:00Z');
    expect([later.waybillPerOrder.value.toString(), later.returnRecoveryRatio.value.toString()]).toEqual(['2.8', '0.8']);
    expect((await resolved(env, 'X', '2026-09-09T04:00:00Z')).returnRecoveryRatio.value.toString()).toBe('1');
    expect((await getSellerFee(env.deps, env.actor.scope, env.stores[0])).history).toHaveLength(2);
  });

  it('同一生效日期再次保存：要带版本号修改那一行；版本过期 409；变更历史有前后值', async () => {
    const env = await makeCostEnv();
    const first = await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '1' });
    await expect(putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '3' })).rejects.toMatchObject({ status: 409, code: 'DUPLICATE' });
    const second = await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '3', expectedVersion: first.version });
    expect(second).toMatchObject({ waybillPerOrder: '3.0000', version: 2, id: first.id });
    await expect(putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '4', expectedVersion: 1 })).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    const logs = await env.deps.db.costChangeLog.findMany({ where: { tenantId: env.tenantId, entity: 'SELLER_FEE' }, orderBy: { at: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['CREATE', 'UPDATE']);
    expect(logs[1]?.before).toMatchObject({ waybillPerOrder: '2.8000' });
  });

  it('校验：店铺默认缺字段、比例超过 1、负数 → 400；删除商品覆盖后回退店铺默认，事件包含全部字段', async () => {
    const env = await makeCostEnv();
    await expect(putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8' })).rejects.toMatchObject({ status: 400 });
    await expect(putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0', returnRecoveryRatio: '1.2' })).rejects.toMatchObject({ status: 400 });
    await expect(putProduct(env.deps, env.actor, 'P1', { ...base(env), waybillPerOrder: '-1' })).rejects.toMatchObject({ status: 400 });

    await putStoreDefault(env.deps, env.actor, { ...base(env), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '1' });
    const o = await putProduct(env.deps, env.actor, 'P1', { ...base(env), waybillPerOrder: '6' });
    await expect(deleteProduct(env.deps, env.actor, 'P1', env.stores[0], o.version + 1)).rejects.toMatchObject({ status: 409 });
    await deleteProduct(env.deps, env.actor, 'P1', env.stores[0], o.version);
    expect((await resolved(env, 'P1')).waybillPerOrder.value.toString()).toBe('2.8');
    expect((await events(env)).at(-1)).toMatchObject({ productId: 'P1', fields: ['waybill', 'packaging', 'returnRecovery'] });
    await expect(deleteProduct(env.deps, env.actor, 'P1', env.stores[0], 1)).rejects.toMatchObject({ status: 404 });
  });

  it('跨租户：其他租户读不到、写不了这家店的费用配置', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await putStoreDefault(a.deps, a.actor, { ...base(a), waybillPerOrder: '2.8', packagingPerUnit: '0.5', returnRecoveryRatio: '1' });
    await expect(getSellerFee(b.deps, tenantScope(b.tenantId), a.stores[0])).rejects.toMatchObject({ status: 404 });
    await expect(putStoreDefault(b.deps, b.actor, { ...base(a), waybillPerOrder: '9', packagingPerUnit: '9', returnRecoveryRatio: '1' })).rejects.toMatchObject({ status: 404 });
    await expect(putProduct(b.deps, b.actor, 'P1', { ...base(a), waybillPerOrder: '9' })).rejects.toMatchObject({ status: 404 });
    await expect(deleteProduct(b.deps, b.actor, 'P1', a.stores[0], 1)).rejects.toMatchObject({ status: 404 });
    expect(await getSellerFeeStatus(b.deps, tenantScope(b.tenantId), a.stores[0])).toEqual({ configured: false });
  });
});
