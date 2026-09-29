import { Queue } from 'bullmq';
import { createDb } from '../shared/db.js';
import { EventBus } from '../shared/events.js';
import { Incoming } from '../shared/incoming.js';
import type { QuotaChecker } from '../shared/quota.js';
import { DbQuotaChecker } from '../tenancy/quota.js';
import { createRedis } from '../shared/redis.js';
import { Storage, storageConfigFromEnv } from '../shared/storage.js';
import { InMemoryStoreBindingLookup, type StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import { DbStoreBindingLookup } from '../tenancy/store-lookup.js';
import type { IngestDeps } from './deps.js';
import { INGEST_QUEUE } from './jobs/queue.js';
import { ReportRegistry } from './registry.js';
import { registerPlatformReports } from '../platforms/index.js';
import { registerWriters } from './writers.js';

/**
 * 按环境变量组装 003 的依赖（web 与 worker 共用）。
 * 店铺绑定用 001 的 Store 表（DbStoreBindingLookup）；只有设置了 DEV_STORE_BINDINGS（开发、测试）时才用内存替身，
 * 生产环境启动时会被 assertNoStubsInProduction 拦下。配额用 001 的 DbQuotaChecker。
 */
export function createIngestDeps(
  env: NodeJS.ProcessEnv = process.env,
  overrides: { stores?: StoreBindingLookup; quota?: QuotaChecker; registry?: ReportRegistry } = {},
): IngestDeps {
  const redis = createRedis(env['REDIS_URL']);
  const db = createDb(env['DATABASE_URL']);
  const registry = overrides.registry ?? new ReportRegistry();
  registerWriters(registry);
  // 报表规格由各平台注册（009）
  registerPlatformReports(registry);
  return {
    db,
    redis,
    storage: new Storage(storageConfigFromEnv(env)),
    incoming: new Incoming(env['INCOMING_DIR'] ?? '/data/incoming'),
    events: new EventBus(redis),
    queue: new Queue(INGEST_QUEUE, { connection: redis }),
    stores: overrides.stores ?? (env['DEV_STORE_BINDINGS'] ? InMemoryStoreBindingLookup.fromEnv(env['DEV_STORE_BINDINGS']) : new DbStoreBindingLookup(db)),
    quota: overrides.quota ?? new DbQuotaChecker(db, redis),
    registry,
    maxUploadBytes: Number(env['MAX_UPLOAD_MB'] ?? '50') * 1024 * 1024,
  };
}
