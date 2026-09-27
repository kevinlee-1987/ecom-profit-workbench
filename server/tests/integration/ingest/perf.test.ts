import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { reparse } from '../../../src/ingest/jobs/reparse.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { orderWriter } from '../../../src/ingest/writers.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { ORDER_HEADER, TEST_ORDER_SPEC } from '../../fixtures/ingest/test-order-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

/** 性能测试（003 T058）：只在 RUN_PERF=1 时运行 */
const run = process.env['RUN_PERF'] === '1' ? describe : describe.skip;

afterAll(closeShared);

function orders(day: string, n: number, exported: string): Buffer {
  const lines = [`导出时间：${exported}`, ORDER_HEADER];
  for (let i = 0; i < n; i++) {
    lines.push(`O${day.replaceAll('-', '')}${String(i).padStart(6, '0')},${day} 10:00:00,${day} 10:01:00,,,P${i % 300},K${i % 900},MC-${i % 900},收纳盒,1,39.90,浙江省,待发货,,,,`);
  }
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function env(): Promise<TestEnv> {
  const e = await makeEnv();
  e.deps.maxUploadBytes = 200 * 1024 * 1024;
  e.deps.registry.registerSpec(TEST_ORDER_SPEC);
  e.deps.registry.registerWriter('ORDER', orderWriter);
  return e;
}

async function ingest(e: TestEnv, content: Buffer, day: string) {
  const r = await handleUpload(e.deps, tenantScope(e.tenantId), fields(e, { rangeFrom: day, rangeTo: day }), file(content));
  return processBatch(e.deps, { tenantId: e.tenantId, storeId: e.storeId, batchId: r.batchId });
}

run('入库性能（003 T058）', () => {
  it('SC-001：1 万行订单报表从上传到入库 ≤ 2 分钟', { timeout: 180_000 }, async () => {
    const e = await env();
    const t = Date.now();
    expect(await ingest(e, orders('2026-09-19', 10_000, '2026-09-20 08:00:00'), '2026-09-19')).toBe('SUCCEEDED');
    const ms = Date.now() - t;
    console.log(`[perf] 10k rows: ${ms} ms`);
    expect(ms).toBeLessThan(120_000);
  });

  it('SC-006：单店 90 天（每天 1,000 行）重新解析 ≤ 15 分钟', { timeout: 1_800_000 }, async () => {
    const e = await env();
    const start = Date.UTC(2026, 5, 1);
    for (let d = 0; d < 90; d++) {
      const day = new Date(start + d * 86_400_000).toISOString().slice(0, 10);
      expect(await ingest(e, orders(day, 1_000, `${day} 23:00:00`), day)).toBe('SUCCEEDED');
    }
    const t = Date.now();
    const r = await reparse(e.deps, { tenantId: e.tenantId, storeId: e.storeId, kind: 'ORDER', from: '2026-06-01', to: '2026-08-29', reason: 'perf' });
    const ms = Date.now() - t;
    console.log(`[perf] reparse ${r.batches} batches: ${ms} ms`);
    expect(r.batches).toBe(90);
    expect(ms).toBeLessThan(15 * 60_000);
  });
});
