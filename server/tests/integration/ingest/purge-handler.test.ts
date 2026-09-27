import { afterAll, describe, expect, it } from 'vitest';
import { handleStorePurge, handleTenantPurge } from '../../../src/ingest/jobs/purge-handler.js';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { recordCollectError } from '../../../src/ingest/services/collect-errors.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { orderWriter } from '../../../src/ingest/writers.js';
import type { PurgeAcker } from '../../../src/shared/purge-ack.js';
import { storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { orderCsv, orderLine, TEST_ORDER_SPEC } from '../../fixtures/ingest/test-order-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

class RecordingAcker implements PurgeAcker {
  acks: Array<[string, string | null, string]> = [];
  async purgeAck(tenantId: string, storeId: string | null, module: string): Promise<void> {
    this.acks.push([tenantId, storeId, module]);
  }
}

async function seeded(): Promise<TestEnv> {
  const env = await makeEnv();
  env.deps.registry.registerSpec(TEST_ORDER_SPEC);
  env.deps.registry.registerWriter('ORDER', orderWriter);
  const scope = tenantScope(env.tenantId);
  const r = await handleUpload(env.deps, scope, fields(env), file(orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1' })])));
  expect(await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).toBe('SUCCEEDED');
  await recordCollectError(env.deps, scope, {
    storeId: env.storeId, kind: 'ORDER', step: 'DOWNLOADING', code: 'NETWORK', pluginVersion: '0.3.0', adapterVersion: 'pdd-1', pageMarker: '/x',
  });
  return env;
}

async function counts(env: TestEnv) {
  const where = { tenantId: env.tenantId };
  const scope = tenantScope(env.tenantId);
  return {
    orders: await env.deps.db.order.count({ where }),
    batches: await env.deps.db.ingestBatch.count({ where }),
    sync: await env.deps.db.syncStatus.count({ where }),
    errors: await env.deps.db.extensionErrorReport.count({ where }),
    raw: (await env.deps.storage.listKeys(scope, storePrefix(scope, env.storeId))).length,
  };
}

describe('store.purge / tenant.purge（003 T070）', () => {
  it('store.purge：删除该店铺的数据和原始文件并确认；重复投递安全；不影响其他租户', async () => {
    const a = await seeded();
    const b = await seeded();
    const acker = new RecordingAcker();
    const payload = { tenantId: a.tenantId, storeId: a.storeId };
    await handleStorePurge(a.deps, acker, payload);
    await handleStorePurge(a.deps, acker, payload);
    expect(await counts(a)).toEqual({ orders: 0, batches: 0, sync: 0, errors: 1, raw: 0 });
    expect(await counts(b)).toEqual({ orders: 1, batches: 1, sync: 1, errors: 1, raw: 1 });
    expect(acker.acks).toEqual([
      [a.tenantId, a.storeId, 'ingest'],
      [a.tenantId, a.storeId, 'ingest'],
    ]);
  });

  it('跨租户：用别的租户名义 purge 这家店，什么都不会删', async () => {
    const a = await seeded();
    const b = await seeded();
    await handleStorePurge(a.deps, new RecordingAcker(), { tenantId: b.tenantId, storeId: a.storeId });
    expect(await counts(a)).toEqual({ orders: 1, batches: 1, sync: 1, errors: 1, raw: 1 });
  });

  it('tenant.purge：删除该租户全部 003 数据，包括采集错误', async () => {
    const a = await seeded();
    const acker = new RecordingAcker();
    await handleTenantPurge(a.deps, acker, { tenantId: a.tenantId });
    expect(await counts(a)).toEqual({ orders: 0, batches: 0, sync: 0, errors: 0, raw: 0 });
    expect(acker.acks).toEqual([[a.tenantId, null, 'ingest']]);
  });
});
