import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { purgeExpiredRaw, retentionCutoff } from '../../../src/ingest/jobs/purge.js';
import { deleteStoreRawFiles } from '../../../src/ingest/services/store-data.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, csv, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

const NOW = new Date('2026-09-27T12:00:00Z');

async function batchWithCoverage(env: TestEnv, tag: string, coverageTo: string) {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(csv([`${tag},P1,10,1,2026-09-19 10:00:00,,${env.platformStoreId}`])));
  expect(await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).toBe('SUCCEEDED');
  const d = new Date(`${coverageTo}T00:00:00Z`);
  await env.deps.db.ingestBatch.updateMany({ where: { tenantId: env.tenantId, id: r.batchId }, data: { coverageFrom: d, coverageTo: d } });
  const b = await env.deps.db.ingestBatch.findFirst({ where: { tenantId: env.tenantId, id: r.batchId } });
  if (!b) throw new Error('批次不存在');
  return b;
}

const rawKeys = (env: TestEnv) => env.deps.storage.listKeys(tenantScope(env.tenantId), storePrefix(tenantScope(env.tenantId), env.storeId));

describe('原始文件保存期（003 T059）', () => {
  it('13 个月的截止日按自然月计算', () => {
    expect(retentionCutoff(NOW).toISOString().slice(0, 10)).toBe('2025-08-27');
  });

  it('覆盖结束日早于 13 个月前的批次：删除原始文件并标记 rawPurgedAt（共用同一文件的子批次一并标记）；未过期的保留', async () => {
    const env = await makeEnv();
    const old = await batchWithCoverage(env, 'A1', '2025-08-26');
    const keep = await batchWithCoverage(env, 'A2', '2025-08-27');
    const child = await env.deps.db.ingestBatch.create({
      data: { ...old, id: `${old.id}-child`, triggeredBy: 'REPARSE', parentBatchId: old.id, failure: undefined },
    });

    expect(await purgeExpiredRaw(env.deps, NOW)).toBeGreaterThanOrEqual(1);
    expect(await rawKeys(env)).toEqual([keep.rawObjectKey]);
    const after = await env.deps.db.ingestBatch.findMany({ where: { tenantId: env.tenantId }, orderBy: { receivedAt: 'asc' } });
    const byId = new Map(after.map((b) => [b.id, b]));
    expect(byId.get(old.id)?.rawPurgedAt).toEqual(NOW);
    expect(byId.get(child.id)?.rawPurgedAt).toEqual(NOW);
    expect(byId.get(keep.id)?.rawPurgedAt).toBeNull();
    // 元数据保留；再次运行不会重复处理
    expect(byId.get(old.id)?.status).toBe('SUCCEEDED');
    await purgeExpiredRaw(env.deps, NOW);
    expect(await rawKeys(env)).toEqual([keep.rawObjectKey]);
  });

  it('deleteStoreRawFiles：删除店铺前缀下全部原始文件并标记批次，不影响其他租户', async () => {
    const a = await makeEnv();
    const b = await makeEnv();
    await batchWithCoverage(a, 'A1', '2026-09-19');
    await batchWithCoverage(b, 'B1', '2026-09-19');
    expect(await deleteStoreRawFiles(a.deps, tenantScope(a.tenantId), a.storeId)).toBe(1);
    expect(await rawKeys(a)).toEqual([]);
    expect(await rawKeys(b)).toHaveLength(1);
    expect((await a.deps.db.ingestBatch.findFirst({ where: { tenantId: a.tenantId } }))?.rawPurgedAt).not.toBeNull();
    expect((await b.deps.db.ingestBatch.findFirst({ where: { tenantId: b.tenantId } }))?.rawPurgedAt).toBeNull();
  });
});
