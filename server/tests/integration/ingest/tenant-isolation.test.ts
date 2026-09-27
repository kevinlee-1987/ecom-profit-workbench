import { UnrecoverableError } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import * as batches from '../../../src/ingest/repo/batch.repo.js';
import { getBatch, getBatchErrors, getSyncStatus, NotFoundError } from '../../../src/ingest/services/status.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { CrossTenantKeyError } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, csv, fields, file, makeEnv } from './helpers.js';

afterAll(closeShared);

describe('跨租户隔离（003 T029，宪章原则 II）', () => {
  it('租户 B 读取租户 A 的批次、行错误或同步状态 → 404', async () => {
    const a = await makeEnv();
    const b = await makeEnv();
    const r = await handleUpload(a.deps, tenantScope(a.tenantId), fields(a), file(csv([`A1,P1,10,1,2026-09-19 10:00:00,,${a.platformStoreId}`])));
    await processBatch(a.deps, { tenantId: a.tenantId, storeId: a.storeId, batchId: r.batchId });

    const asB = tenantScope(b.tenantId);
    await expect(getBatch(a.deps, asB, r.batchId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getBatchErrors(a.deps, asB, r.batchId, 1)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getSyncStatus(a.deps, asB, a.storeId)).rejects.toBeInstanceOf(NotFoundError);
    // 租户 A 自己可以读到
    await expect(getBatch(a.deps, tenantScope(a.tenantId), r.batchId)).resolves.toMatchObject({ status: 'SUCCEEDED' });
  });

  it('伪造 tenantId 的任务执行失败（不重试），没有写入任何数据', async () => {
    const a = await makeEnv();
    const b = await makeEnv();
    const r = await handleUpload(a.deps, tenantScope(a.tenantId), fields(a), file(csv([`A1,P1,10,1,2026-09-19 10:00:00,,${a.platformStoreId}`])));
    await expect(processBatch(a.deps, { tenantId: b.tenantId, storeId: a.storeId, batchId: r.batchId })).rejects.toBeInstanceOf(UnrecoverableError);
    const batch = await batches.get(a.deps.db, tenantScope(a.tenantId), r.batchId);
    expect(batch?.status).toBe('RECEIVED');
    const rows = await a.deps.db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM test_rows WHERE store_id = ${a.storeId}`;
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it('对象存储拒绝其他租户的路径', async () => {
    const a = await makeEnv();
    await expect(a.deps.storage.getRawStream(tenantScope(a.tenantId), 'tenants/other/stores/s1/raw/ORDER/2026-09/x.csv')).rejects.toBeInstanceOf(
      CrossTenantKeyError,
    );
    await expect(a.deps.storage.listKeys(tenantScope(a.tenantId), 'tenants/other/')).rejects.toBeInstanceOf(CrossTenantKeyError);
  });

  it('写入器的 raw SQL 带租户条件：其他租户同店铺号的行不会被覆盖', async () => {
    const a = await makeEnv();
    await a.deps.db.$executeRaw`INSERT INTO test_rows VALUES ('someone-else', ${a.storeId}, 'A1', '2026-09-19', 1)`;
    const r = await handleUpload(a.deps, tenantScope(a.tenantId), fields(a), file(csv([`A1,P1,99,1,2026-09-19 10:00:00,,${a.platformStoreId}`])));
    await processBatch(a.deps, { tenantId: a.tenantId, storeId: a.storeId, batchId: r.batchId });
    const rows = await a.deps.db.$queryRaw<Array<{ tenant_id: string; amount: string }>>`
      SELECT tenant_id, amount::text FROM test_rows WHERE store_id = ${a.storeId}`;
    expect(rows).toEqual([{ tenant_id: 'someone-else', amount: '1.0000' }]);
  });
});
