import { UnrecoverableError } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { onConfigChanged, onCostChanged, onIngestCompleted, onRebuildRequested } from '../../../src/profit/jobs/events.js';
import { handleProfitStorePurge, handleProfitTenantPurge } from '../../../src/profit/jobs/purge-handler.js';
import { runProfitJob } from '../../../src/profit/jobs/process.js';
import { putFeeRule } from '../../../src/profit/services/config.service.js';
import { requestRebuild } from '../../../src/profit/services/rebuild.service.js';
import { summary } from '../../../src/profit/services/profit-query.service.js';
import type { PurgeAcker } from '../../../src/shared/purge-ack.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, daily, drain, ingestEvent, makeProfitEnv, profits, seedCost, seedOrders, seedSellerFee, type ProfitEnv } from './helpers.js';

afterAll(closeShared);

const D1 = '2026-09-10';
const D2 = '2026-09-12';

async function seeded(): Promise<ProfitEnv> {
  const env = await makeProfitEnv();
  await seedSellerFee(env);
  await seedCost(env, 'SKU_ID', 'K1', '40');
  await seedOrders(env, [
    { orderNo: 'O1', date: D1, income: '100' },
    { orderNo: 'O2', date: D2, income: '100' },
    { orderNo: 'O3', date: D2, productId: 'P2', skuId: 'K2', income: '30' },
    { orderNo: 'O4', date: D2, income: '100', refundType: 'RETURN_REFUND', refundAmount: '100' },
    { orderNo: 'O5', date: D2, income: '100', refundType: 'REFUND_ONLY', refundAmount: '100' },
  ]);
  await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D1, D2), 'e0');
  await drain(env);
  return env;
}

const versions = async (env: ProfitEnv) => Object.fromEntries((await profits(env)).map((p) => [p.orderNo, p.calcVersion]));

describe('口径修正后重算（005 US5）', () => {
  it('US5-1：补录缺失成本 → 只有相关订单被重算（costMissing 变为 false），其余订单 calcVersion 不变', async () => {
    const env = await seeded();
    expect((await profits(env)).find((p) => p.orderNo === 'O3')?.costMissing).toBe(true);
    await seedCost(env, 'SKU_ID', 'K2', '10');
    await onCostChanged(env.deps, { tenantId: env.tenantId, keys: [{ keyType: 'SKU_ID', keyValue: 'K2', storeId: env.stores[0] }], effectiveFrom: '1970-01-01' }, 'c1');
    await drain(env);
    const p = await profits(env);
    expect(p.find((x) => x.orderNo === 'O3')?.costMissing).toBe(false);
    expect(await versions(env)).toEqual({ O1: 1, O2: 1, O3: 2, O4: 1, O5: 1 });
  });

  it('FR-020：修改店铺费率覆盖（从 D2 起）只重算该店铺 D2 之后的订单；只改可回收比例时只有退货退款订单变化', async () => {
    const env = await seeded();
    await putFeeRule(env.deps, { scope: env.scope, userId: 'u1' }, { storeId: env.stores[0], feeKind: 'TECH_SERVICE', method: 'RATE_OF_INCOME', value: '0.01', effectiveFrom: D2 });
    const events = await env.deps.db.outboxEvent.findMany({ where: { tenantId: env.tenantId, type: 'config.changed' } });
    expect(events).toHaveLength(1);
    await onConfigChanged(env.deps, events[0]?.payload, 'cfg1');
    await drain(env);
    expect(await versions(env)).toMatchObject({ O1: 1, O2: 2, O3: 2 });

    await env.deps.db.sellerFeeConfig.updateMany({ where: { tenantId: env.tenantId, storeId: env.stores[0] }, data: { returnRecoveryRatio: '0.5' } });
    const before = await versions(env);
    await onConfigChanged(env.deps, { tenantId: env.tenantId, storeId: env.stores[0], what: 'SELLER_FEE', effectiveFrom: '1970-01-01', fields: ['returnRecovery'] }, 'cfg2');
    await drain(env);
    const after = await versions(env);
    expect(after['O4']).toBe((before['O4'] ?? 0) + 1);
    expect({ ...after, O4: 0 }).toEqual({ ...before, O4: 0 });
  });

  it('US5-2：重建期间读接口返回旧结果并提示重算中；完成后切换到新结果，旧 run 被清理', async () => {
    const env = await seeded();
    const old = await env.deps.db.storeProfitState.findFirst({ where: { tenantId: env.tenantId } });
    const before = await summary(env.deps, env.scope, { storeIds: [env.stores[0]], from: D1, to: D2 });

    // 模拟重建进行中：数值仍来自旧 run
    await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId }, data: { rebuildingRunId: 'running' } });
    await seedCost(env, 'SKU_ID', 'K1', '45', D2);
    const during = await summary(env.deps, env.scope, { storeIds: [env.stores[0]], from: D1, to: D2 });
    expect(during.rebuilding).toBe(true);
    expect(during.series).toEqual(before.series);
    await expect(requestRebuild(env.deps, { scope: env.scope, userId: 'u1' }, { storeId: env.stores[0], reason: '成本改了' })).rejects.toMatchObject({ status: 409 });
    await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId }, data: { rebuildingRunId: null } });

    await requestRebuild(env.deps, { scope: env.scope, userId: 'u1' }, { storeId: env.stores[0], reason: '成本改了' });
    const [ev] = await env.deps.db.outboxEvent.findMany({ where: { tenantId: env.tenantId, type: 'rebuild.requested' } });
    await onRebuildRequested(env.deps, ev?.payload, 'r1');
    await drain(env);

    const state = await env.deps.db.storeProfitState.findFirst({ where: { tenantId: env.tenantId } });
    expect(state?.activeRunId).not.toBe(old?.activeRunId);
    expect(state?.rebuildingRunId).toBeNull();
    const after = await summary(env.deps, env.scope, { storeIds: [env.stores[0]], from: D1, to: D2 });
    expect(after.rebuilding).toBe(false);
    expect(after.series.find((s) => s.bucket === D2)?.estimatedProfit).not.toBe(before.series.find((s) => s.bucket === D2)?.estimatedProfit);
    expect(after.series.find((s) => s.bucket === D1)).toEqual(before.series.find((s) => s.bucket === D1));
    // 旧 run 的结果被 cleanup-runs 删除
    expect(await env.deps.db.orderProfit.count({ where: { tenantId: env.tenantId, runId: old?.activeRunId ?? '' } })).toBe(0);
    expect(await env.deps.db.profitRun.findMany({ where: { tenantId: env.tenantId }, select: { status: true } })).toEqual([{ status: 'SUCCEEDED' }]);
  });

  it('重建配额：超额 429；reason 不能冒充运营方的 reparse', async () => {
    const env = await seeded();
    env.quota.rebuild = { ok: false, retryAfterSec: 60 };
    await expect(requestRebuild(env.deps, { scope: env.scope, userId: 'u1' }, { storeId: env.stores[0], reason: 'x' })).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED' });
    env.quota.rebuild = { ok: true };
    await expect(requestRebuild(env.deps, { scope: env.scope, userId: 'u1' }, { storeId: env.stores[0], reason: 'reparse:ORDER:x' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('租户隔离（005 T044）', () => {
  it('租户 B 的 scope 读不到 A 的数据；伪造 tenantId 的任务不执行、不写入；漏写 tenantId 被守卫拦下', async () => {
    const a = await seeded();
    const b = await makeProfitEnv();
    await expect(summary(b.deps, tenantScope(b.tenantId), { storeIds: [a.stores[0]], from: D1, to: D2 })).rejects.toMatchObject({ status: 404 });
    // 用 B 的依赖（B 的店铺绑定）执行一个声称属于 A 的任务
    await expect(runProfitJob(b.deps, 'recalc-orders', { tenantId: b.tenantId, storeId: a.stores[0], dates: [D1] }, 'forged')).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await b.deps.db.orderProfit.count({ where: { tenantId: b.tenantId } })).toBe(0);
    await expect(a.deps.db.orderProfit.findMany({ where: { storeId: a.stores[0] } })).rejects.toThrow(/tenantId/);
  });
});

class RecordingAcker implements PurgeAcker {
  acks: Array<[string, string | null, string]> = [];
  async purgeAck(tenantId: string, storeId: string | null, module: string): Promise<void> {
    this.acks.push([tenantId, storeId, module]);
  }
}

describe('store.purge / tenant.purge（005 T082）', () => {
  it('删除店铺的全部利润结果，幂等；不影响其他租户；tenant.purge 再删费率覆盖', async () => {
    const a = await seeded();
    const b = await seeded();
    await putFeeRule(a.deps, { scope: a.scope, userId: 'u1' }, { storeId: a.stores[0], feeKind: 'COMMISSION', method: 'RATE_OF_INCOME', value: '0.01', effectiveFrom: D1 });
    const acker = new RecordingAcker();
    await handleProfitStorePurge(a.deps, acker, { tenantId: a.tenantId, storeId: a.stores[0] });
    await handleProfitStorePurge(a.deps, acker, { tenantId: a.tenantId, storeId: a.stores[0] });
    for (const model of ['orderProfit', 'profitDaily', 'orderProfitEvent', 'storeProfitState', 'profitRun'] as const) {
      expect(await (a.deps.db[model] as unknown as { count: (x: unknown) => Promise<number> }).count({ where: { tenantId: a.tenantId } }), model).toBe(0);
    }
    expect(await a.deps.db.feeRule.count({ where: { tenantId: a.tenantId } })).toBe(1);
    expect((await daily(b)).length).toBeGreaterThan(0);
    await handleProfitTenantPurge(a.deps, acker, { tenantId: a.tenantId });
    expect(await a.deps.db.feeRule.count({ where: { tenantId: a.tenantId } })).toBe(0);
    expect(acker.acks).toEqual([
      [a.tenantId, a.stores[0], 'profit'],
      [a.tenantId, a.stores[0], 'profit'],
      [a.tenantId, null, 'profit'],
    ]);
  });
});
