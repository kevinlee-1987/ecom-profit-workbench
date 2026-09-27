import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IngestDeps, IngestQueue } from '../../../src/ingest/deps.js';
import { ReportRegistry, type Writer } from '../../../src/ingest/registry.js';
import { createDb, type Db } from '../../../src/shared/db.js';
import type { EventType } from '../../../src/shared/events.js';
import { Incoming } from '../../../src/shared/incoming.js';
import type { QuotaChecker, QuotaResult } from '../../../src/shared/quota.js';
import { createRedis, type Redis } from '../../../src/shared/redis.js';
import { Storage } from '../../../src/shared/storage.js';
import { InMemoryStoreBindingLookup } from '../../../src/shared/tenancy/store-lookup.js';
import { TEST_SPEC, type TestRow } from '../../fixtures/ingest/test-spec.js';

/** 集成测试：真实 Postgres / Redis / MinIO，事件和队列用记录调用的替身 */
export interface Published {
  type: EventType;
  payload: Record<string, unknown>;
  dedupeId: string;
}

export class FakeQuota implements QuotaChecker {
  result: QuotaResult = { ok: true };
  async checkUpload(): Promise<QuotaResult> {
    return this.result;
  }
  async checkRebuild(): Promise<QuotaResult> {
    return { ok: true };
  }
}

export const HEADER = '订单编号,商品编号,金额(元),数量,下单时间,备注,店铺编号';

export function csv(lines: string[]): Buffer {
  return Buffer.from([HEADER, ...lines].join('\n'), 'utf8');
}

let shared: { db: Db; redis: Redis } | null = null;
export function sharedClients(): { db: Db; redis: Redis } {
  shared ??= { db: createDb(), redis: createRedis() };
  return shared;
}

export async function closeShared(): Promise<void> {
  if (!shared) return;
  await shared.db.$disconnect();
  shared.redis.disconnect();
  shared = null;
}

/** 测试写入器：把行写进 test_rows 表（在入库事务中），返回实际变化的日期；failNext 为 true 时写入后抛错 */
export async function ensureTestTable(db: Db): Promise<void> {
  await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS test_rows (
    tenant_id text NOT NULL, store_id text NOT NULL, order_no text NOT NULL, biz_date date NOT NULL,
    amount numeric(18,4) NOT NULL, PRIMARY KEY (store_id, order_no))`);
}

export function testWriter(state: { failNext: boolean }): Writer {
  return async (tx, scope, ctx, rows) => {
    const changed = new Set<string>();
    for (const r of rows as TestRow[]) {
      const bizDate = TEST_SPEC.bizDateOf(r);
      const n = await tx.$executeRaw`
        INSERT INTO test_rows (tenant_id, store_id, order_no, biz_date, amount)
        VALUES (${scope.tenantId}, ${ctx.storeId}, ${r.orderNo}, ${bizDate}::date, ${r.amount}::numeric)
        ON CONFLICT (store_id, order_no) DO UPDATE SET amount = EXCLUDED.amount, biz_date = EXCLUDED.biz_date
        WHERE test_rows.tenant_id = ${scope.tenantId}`;
      if (n > 0) changed.add(bizDate);
    }
    if (state.failNext) {
      state.failNext = false;
      throw new Error('注入的写入器异常');
    }
    return { changedDates: [...changed] };
  };
}

export interface TestEnv {
  deps: IngestDeps;
  tenantId: string;
  storeId: string;
  platformStoreId: string;
  published: Published[];
  enqueued: Array<{ name: string; data: Record<string, unknown>; jobId: string }>;
  quota: FakeQuota;
  stores: InMemoryStoreBindingLookup;
  writerState: { failNext: boolean };
  publishFailNext: { value: boolean };
}

export async function makeEnv(): Promise<TestEnv> {
  const { db, redis } = sharedClients();
  await ensureTestTable(db);
  const tenantId = `t${randomUUID().replaceAll('-', '')}`;
  const storeId = `s${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const platformStoreId = `PDD${Math.floor(Math.random() * 1e8)}`;
  const stores = new InMemoryStoreBindingLookup([
    { storeId, tenantId, platform: 'PDD', platformStoreId, status: 'ACTIVE', syncEnabled: true },
  ]);
  const quota = new FakeQuota();
  const writerState = { failNext: false };
  const publishFailNext = { value: false };
  const published: Published[] = [];
  const enqueued: TestEnv['enqueued'] = [];
  const registry = new ReportRegistry();
  registry.registerSpec(TEST_SPEC);
  registry.registerWriter('ORDER', testWriter(writerState));
  const queue: IngestQueue = {
    add: async (name, data, opts) => {
      enqueued.push({ name, data, jobId: opts.jobId });
    },
  };
  const deps: IngestDeps = {
    db,
    redis,
    storage: new Storage({
      endpoint: process.env['S3_ENDPOINT'] ?? 'http://127.0.0.1:59000',
      region: 'ap-hongkong',
      bucket: process.env['S3_BUCKET'] ?? 'pdd-raw-test',
      accessKeyId: process.env['S3_ACCESS_KEY'] ?? 'pddminio',
      secretAccessKey: process.env['S3_SECRET_KEY'] ?? 'pddminio-secret',
      forcePathStyle: true,
    }),
    incoming: new Incoming(await mkdtemp(join(tmpdir(), 'incoming-'))),
    events: {
      publish: async (type, payload, dedupeId) => {
        if (publishFailNext.value) {
          publishFailNext.value = false;
          throw new Error('注入的事件发送异常');
        }
        published.push({ type, payload, dedupeId });
        return [];
      },
    },
    queue,
    stores,
    quota,
    registry,
    maxUploadBytes: 1024 * 1024,
  };
  return { deps, tenantId, storeId, platformStoreId, published, enqueued, quota, stores, writerState, publishFailNext };
}

export function fields(env: TestEnv, over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    storeId: env.storeId,
    kind: 'ORDER',
    rangeFrom: '2026-09-19',
    rangeTo: '2026-09-19',
    downloadedAt: '2026-09-20T01:00:00+08:00',
    platformStoreId: env.platformStoreId,
    pluginVersion: '0.1.0',
    ...over,
  };
}

export const file = (content: Buffer, name = 'orders.csv') => ({ name, stream: Readable.from([content]) });
