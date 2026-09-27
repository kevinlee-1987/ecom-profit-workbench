import { afterAll, describe, expect, it } from 'vitest';
import { runCommit } from '../../../src/costs/jobs/commit.js';
import { runPreview } from '../../../src/costs/jobs/preview.js';
import { confirmImport, getImport, uploadImport } from '../../../src/costs/services/import.service.js';
import { closeShared, costXlsx, fileOf, makeCostEnv } from './helpers.js';

/** 成本导入性能（004 T027，SC-002）：只在 RUN_PERF=1 时运行 */
const run = process.env['RUN_PERF'] === '1' ? describe : describe.skip;

afterAll(closeShared);

run('成本导入性能（004 SC-002）', () => {
  it('1 万行：预览 ≤ 30 秒，确认写入 ≤ 60 秒', { timeout: 180_000 }, async () => {
    const env = await makeCostEnv();
    const sku = Array.from({ length: 10_000 }, (_, i) => [`商品${i}`, '默认', `P${i % 2000}`, `K${i}`, i % 2 ? `MC-${i}` : '', i % 2 ? '全部店铺' : '仅本店', `${(i % 97) + 1}.5`, '']);
    const file = await costXlsx({ sku });
    const { batchId } = await uploadImport(env.deps, env.actor, { storeId: env.stores[0] }, fileOf(file));

    let t = Date.now();
    await runPreview(env.deps, { tenantId: env.tenantId, batchId });
    const previewMs = Date.now() - t;
    expect((await getImport(env.deps, env.actor.scope, batchId)).counts).toMatchObject({ new: 10_000, error: 0 });

    await confirmImport(env.deps, env.actor, batchId, { mode: 'ALL_VALID_ROWS' });
    t = Date.now();
    expect(await runCommit(env.deps, { tenantId: env.tenantId, batchId })).toBe('COMMITTED');
    const commitMs = Date.now() - t;
    console.log(`[perf] cost import 10k rows: preview ${previewMs} ms, commit ${commitMs} ms`);
    expect(previewMs).toBeLessThan(30_000);
    expect(commitMs).toBeLessThan(60_000);
  });
});
