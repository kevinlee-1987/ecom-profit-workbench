import { afterAll, describe, expect, it } from 'vitest';
import { fullRebuild } from '../../../src/profit/jobs/rebuild.js';
import { closeShared, makeProfitEnv, seedCost, seedOrders, seedSellerFee, type OrderSeed } from './helpers.js';

/** 全量重建性能（005 T070，SC-004）：只在 RUN_PERF=1 时运行 */
const run = process.env['RUN_PERF'] === '1' ? describe : describe.skip;

afterAll(closeShared);

run('全量重建性能（005 SC-004）', () => {
  it('3 万笔订单（90 天、200 个 SKU）的全量重建 ≤ 10 分钟', { timeout: 900_000 }, async () => {
    const env = await makeProfitEnv();
    await seedSellerFee(env);
    for (let k = 0; k < 200; k++) await seedCost(env, 'SKU_ID', `K${k}`, String(10 + (k % 30)));
    const start = Date.UTC(2026, 5, 1);
    const orders: OrderSeed[] = Array.from({ length: 30_000 }, (_, i) => ({
      orderNo: `O${i}`,
      date: new Date(start + (i % 90) * 86_400_000).toISOString().slice(0, 10),
      productId: `P${i % 50}`,
      skuId: `K${i % 200}`,
      income: `${50 + (i % 50)}.90`,
      refundType: i % 20 === 0 ? 'REFUND_ONLY' : null,
      received: i % 3 === 0,
    }));
    for (let i = 0; i < orders.length; i += 5000) await seedOrders(env, orders.slice(i, i + 5000));

    const t = Date.now();
    const runId = await fullRebuild(env.deps.db, env.deps.redis, env.scope, env.stores[0], { jobId: 'perf', reason: 'perf', store: { platform: 'PDD', shopType: null } });
    const ms = Date.now() - t;
    console.log(`[perf] full rebuild 30k orders: ${ms} ms`);
    expect(await env.deps.db.orderProfit.count({ where: { tenantId: env.tenantId, runId } })).toBe(30_000);
    expect(ms).toBeLessThan(10 * 60_000);
  });
});
