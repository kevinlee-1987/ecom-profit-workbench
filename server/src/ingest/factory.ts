import { Queue } from 'bullmq';
import { createDb } from '../shared/db.js';
import { EventBus } from '../shared/events.js';
import { Incoming } from '../shared/incoming.js';
import { AllowAllQuotaChecker, type QuotaChecker } from '../shared/quota.js';
import { createRedis } from '../shared/redis.js';
import { Storage, storageConfigFromEnv } from '../shared/storage.js';
import { InMemoryStoreBindingLookup, type StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { IngestDeps } from './deps.js';
import { INGEST_QUEUE } from './jobs/queue.js';
import { ReportRegistry } from './registry.js';
import { registerWriters } from './writers.js';

/**
 * 按环境变量组装 003 的依赖（web 与 worker 共用）。
 * 店铺绑定和配额在 001 实现前使用替身，生产环境启动时会被 assertNoStubsInProduction 拦下（003 T062 替换）。
 */
export function createIngestDeps(
  env: NodeJS.ProcessEnv = process.env,
  overrides: { stores?: StoreBindingLookup; quota?: QuotaChecker; registry?: ReportRegistry } = {},
): IngestDeps {
  const redis = createRedis(env['REDIS_URL']);
  const registry = overrides.registry ?? new ReportRegistry();
  registerWriters(registry);
  return {
    db: createDb(env['DATABASE_URL']),
    redis,
    storage: new Storage(storageConfigFromEnv(env)),
    incoming: new Incoming(env['INCOMING_DIR'] ?? '/data/incoming'),
    events: new EventBus(redis),
    queue: new Queue(INGEST_QUEUE, { connection: redis }),
    stores: overrides.stores ?? InMemoryStoreBindingLookup.fromEnv(env['DEV_STORE_BINDINGS']),
    quota: overrides.quota ?? new AllowAllQuotaChecker(),
    registry,
    maxUploadBytes: Number(env['MAX_UPLOAD_MB'] ?? '50') * 1024 * 1024,
  };
}
