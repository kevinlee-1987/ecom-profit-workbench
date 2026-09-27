import { afterAll, describe, expect, it } from 'vitest';
import * as records from '../../../src/costs/repo/cost-record.repo.js';
import { correct, history, impact, listRecords, removeRecord, reprice } from '../../../src/costs/services/cost-record.service.js';
import { matchCost } from '../../../src/profit/core/match-cost.js';
import { parseCostRecord } from '../../../src/profit/core/schemas.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, makeCostEnv, seedOrders, type CostEnv } from './helpers.js';

afterAll(closeShared);

const events = async (env: CostEnv) =>
  (await env.deps.db.outboxEvent.findMany({ where: { tenantId: env.tenantId }, orderBy: { createdAt: 'asc' } })).map((e) => e.payload as Record<string, unknown>);
const inputs = async (env: CostEnv) =>
  (await env.deps.db.costRecord.findMany({ where: { tenantId: env.tenantId } })).map((c) => parseCostRecord({ ...c, unitCost: c.unitCost.toString() }));
const at = (env: CostEnv, d: string) => ({ storeId: env.stores[0], merchantCode: null, skuId: 'K1', productId: 'P1', orderedAt: new Date(`${d}T04:00:00Z`) });
const sku = (env: CostEnv) => ({ keyType: 'SKU_ID', keyValue: 'K1', storeId: env.stores[0] });

describe('在线调价、修正、删除（004 US2）', () => {
  it('US2-1：调价新增一条记录，之前的订单仍按旧成本；事件 effectiveFrom 为调价日', async () => {
    const env = await makeCostEnv();
    await reprice(env.deps, env.actor, { ...sku(env), unitCost: '20', effectiveFrom: '2026-09-01' });
    await reprice(env.deps, env.actor, { ...sku(env), unitCost: '22', effectiveFrom: '2026-09-10' });
    const list = await inputs(env);
    expect(matchCost(at(env, '2026-09-09'), list)?.unitCost.toString()).toBe('20');
    expect(matchCost(at(env, '2026-09-10'), list)?.unitCost.toString()).toBe('22');
    expect((await events(env)).map((e) => e['effectiveFrom'])).toEqual(['2026-09-01', '2026-09-10']);
  });

  it('US2-2：修正原记录，保留修正前的值和修改人；改日期时事件取新旧较早的日期', async () => {
    const env = await makeCostEnv();
    const r = await reprice(env.deps, env.actor, { ...sku(env), unitCost: '2', effectiveFrom: '2026-09-01' });
    await reprice(env.deps, env.actor, { ...sku(env), unitCost: '25', effectiveFrom: '2026-09-10' });
    const fixed = await correct(env.deps, { ...env.actor, userId: 'u2' }, r.id, { unitCost: '20', expectedVersion: 1 });
    expect(fixed).toMatchObject({ unitCost: '20.0000', version: 2, updatedBy: 'u2' });
    expect(matchCost(at(env, '2026-09-05'), await inputs(env))?.unitCost.toString()).toBe('20');

    const h = await history(env.deps, env.actor.scope, r.id);
    expect(h.records.map((x) => [x.effectiveFrom, x.unitCost])).toEqual([
      ['2026-09-01', '20.0000'],
      ['2026-09-10', '25.0000'],
    ]);
    const upd = h.changes.find((c) => c.action === 'UPDATE');
    expect(upd).toMatchObject({ actorUserId: 'u2', before: { unitCost: '2.0000' }, after: { unitCost: '20.0000' }, source: 'ONLINE' });

    await correct(env.deps, env.actor, r.id, { effectiveFrom: '2026-08-20', expectedVersion: 2 });
    expect((await events(env)).at(-1)).toMatchObject({ effectiveFrom: '2026-08-20' });
    await correct(env.deps, env.actor, r.id, { effectiveFrom: '2026-09-05', expectedVersion: 3 });
    expect((await events(env)).at(-1)).toMatchObject({ effectiveFrom: '2026-08-20' });
  });

  it('US2-3：删除后改用前一条；没有前一条则成本缺失；impact 的订单数与实际一致；删除也进历史', async () => {
    const env = await makeCostEnv();
    const [s1] = env.stores;
    const first = await reprice(env.deps, env.actor, { ...sku(env), unitCost: '20', effectiveFrom: '2026-09-01' });
    const second = await reprice(env.deps, env.actor, { ...sku(env), unitCost: '22', effectiveFrom: '2026-09-10' });
    await seedOrders(env, s1, [
      { orderNo: 'A', productId: 'P1', skuId: 'K1', at: '2026-09-05T02:00:00Z' },
      { orderNo: 'B', productId: 'P1', skuId: 'K1', at: '2026-09-12T02:00:00Z' },
      { orderNo: 'C', productId: 'P1', skuId: 'K1', at: '2026-09-15T02:00:00Z' },
      { orderNo: 'D', productId: 'P1', skuId: 'K9', at: '2026-09-15T02:00:00Z' },
    ]);
    expect(await impact(env.deps, env.actor.scope, second.id)).toEqual({ affectedOrders: 2, dateFrom: '2026-09-10', dateTo: null, fallback: 'PREVIOUS_RECORD' });
    expect(await impact(env.deps, env.actor.scope, first.id)).toEqual({ affectedOrders: 1, dateFrom: '2026-09-01', dateTo: '2026-09-09', fallback: 'COST_MISSING' });

    await removeRecord(env.deps, env.actor, second.id, 1);
    expect(matchCost(at(env, '2026-09-12'), await inputs(env))?.unitCost.toString()).toBe('20');
    expect((await events(env)).at(-1)).toMatchObject({ effectiveFrom: '2026-09-10' });
    await removeRecord(env.deps, env.actor, first.id, 1);
    expect(matchCost(at(env, '2026-09-12'), await inputs(env))).toBeNull();
    const logs = await env.deps.db.costChangeLog.findMany({ where: { tenantId: env.tenantId, action: 'DELETE' } });
    expect(logs.map((l) => (l.before as { unitCost: string }).unitCost).sort()).toEqual(['20.0000', '22.0000']);
  });

  it('并发与重复：过期的 expectedVersion → 409 CONFLICT；同键同范围同日期 → 409 DUPLICATE（调价和修正都会查）', async () => {
    const env = await makeCostEnv();
    const r = await reprice(env.deps, env.actor, { ...sku(env), unitCost: '20', effectiveFrom: '2026-09-01' });
    await reprice(env.deps, env.actor, { ...sku(env), unitCost: '21', effectiveFrom: '2026-09-10' });
    await expect(reprice(env.deps, env.actor, { ...sku(env), unitCost: '9', effectiveFrom: '2026-09-01' })).rejects.toMatchObject({ status: 409, code: 'DUPLICATE' });
    await correct(env.deps, env.actor, r.id, { unitCost: '19', expectedVersion: 1 });
    await expect(correct(env.deps, env.actor, r.id, { unitCost: '18', expectedVersion: 1 })).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    await expect(removeRecord(env.deps, env.actor, r.id, 1)).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    await expect(correct(env.deps, env.actor, r.id, { effectiveFrom: '2026-09-10', expectedVersion: 2 })).rejects.toMatchObject({ status: 409, code: 'DUPLICATE' });
    // 失败的操作不留下历史和事件
    expect(await env.deps.db.costChangeLog.count({ where: { tenantId: env.tenantId } })).toBe(3);
    expect(await env.deps.db.outboxEvent.count({ where: { tenantId: env.tenantId } })).toBe(3);
  });

  it('输入校验：负数、非法日期 400；删除缺版本 400', async () => {
    const env = await makeCostEnv();
    await expect(reprice(env.deps, env.actor, { ...sku(env), unitCost: '-1', effectiveFrom: '2026-09-01' })).rejects.toMatchObject({ status: 400 });
    await expect(reprice(env.deps, env.actor, { ...sku(env), unitCost: '1', effectiveFrom: '9月1日' })).rejects.toMatchObject({ status: 400 });
    const r = await reprice(env.deps, env.actor, { ...sku(env), unitCost: '1', effectiveFrom: '2026-09-01' });
    await expect(removeRecord(env.deps, env.actor, r.id, Number.NaN)).rejects.toMatchObject({ status: 400 });
  });

  it('跨租户：其他租户看不到、改不了、删不了这条记录，也不能往别人的店铺调价', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    const r = await reprice(a.deps, a.actor, { ...sku(a), unitCost: '20', effectiveFrom: '2026-09-01' });
    const bScope = tenantScope(b.tenantId);
    await expect(correct(b.deps, b.actor, r.id, { unitCost: '1', expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(removeRecord(b.deps, b.actor, r.id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(history(b.deps, bScope, r.id)).rejects.toMatchObject({ status: 404 });
    await expect(impact(b.deps, bScope, r.id)).rejects.toMatchObject({ status: 404 });
    await expect(reprice(b.deps, b.actor, { ...sku(a), unitCost: '1', effectiveFrom: '2026-09-02' })).rejects.toMatchObject({ status: 404 });
    await expect(listRecords(b.deps, bScope, { storeId: a.stores[0] })).rejects.toMatchObject({ status: 404 });
    expect((await records.get(a.deps.db, a.actor.scope, r.id))?.unitCost.toFixed(0)).toBe('20');
  });
});

describe('多店共用成本（004 US5）', () => {
  it('US5-1、US5-2：共用 30 元，店铺 2 单独设置 28 元 → 店铺 1、3 按 30，店铺 2 按 28；列表标明共用并附影响店铺数', async () => {
    const env = await makeCostEnv();
    const [s1, s2, s3] = env.stores;
    await reprice(env.deps, env.actor, { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', unitCost: '30', effectiveFrom: '1970-01-01' });
    await reprice(env.deps, env.actor, { keyType: 'MERCHANT_CODE', keyValue: 'MC-1', storeId: s2, unitCost: '28', effectiveFrom: '1970-01-01' });
    const list = await inputs(env);
    const o = (storeId: string) => ({ storeId, merchantCode: 'MC-1', skuId: 'K1', productId: 'P1', orderedAt: new Date('2026-09-19T02:00:00Z') });
    expect([s1, s2, s3].map((s) => matchCost(o(s), list)?.unitCost.toString())).toEqual(['30', '28', '30']);

    const view = await listRecords(env.deps, env.actor.scope, { storeId: s1 });
    expect(view.items.map((i) => [i.shared, i.affectsStores, i.unitCost])).toEqual([[true, 3, '30.0000']]);
    const view2 = await listRecords(env.deps, env.actor.scope, { storeId: s2 });
    expect(view2.items.map((i) => [i.shared, i.unitCost]).sort()).toEqual([
      [false, '28.0000'],
      [true, '30.0000'],
    ]);
    expect((await events(env))[0]).not.toHaveProperty('storeId');
  });

  it('US5-3：对 SKU ID 或商品 ID 调价不指定店铺 → 400 SCOPE_INVALID', async () => {
    const env = await makeCostEnv();
    for (const keyType of ['SKU_ID', 'PRODUCT_ID']) {
      await expect(reprice(env.deps, env.actor, { keyType, keyValue: 'X', unitCost: '1', effectiveFrom: '2026-09-01' })).rejects.toMatchObject({
        status: 400,
        code: 'SCOPE_INVALID',
      });
    }
  });
});
