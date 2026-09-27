import { afterAll, describe, expect, it } from 'vitest';
import { createCostDeps } from '../../../src/costs/factory.js';
import { createIngestDeps } from '../../../src/ingest/factory.js';
import { createProfitDeps, profitMissingCostProvider } from '../../../src/profit/factory.js';
import { createProviders } from '../../../src/shared/providers.js';
import { resolveRequestUser } from '../../../src/auth/request-auth.js';
import { assertNoStubsInProduction, clearStubRegistryForTest, listStubs } from '../../../src/shared/stubs.js';

/**
 * 001 T058、SC-006：按生产配置（没有 DEV_STORE_BINDINGS、DEV_AUTH、ADMIN_TOKEN）组装 web 和 worker 的依赖，
 * 不应登记任何替身，assertNoStubsInProduction 不报错。
 */
const PROD_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: process.env['DATABASE_URL'],
  REDIS_URL: process.env['REDIS_URL'],
  S3_ENDPOINT: 'http://127.0.0.1:59000',
  S3_BUCKET: 'pdd-raw-test',
  S3_REGION: 'ap-hongkong',
  S3_ACCESS_KEY: 'x',
  S3_SECRET_KEY: 'y',
  INCOMING_DIR: '/tmp/incoming',
};

const closers: Array<() => Promise<unknown>> = [];
afterAll(async () => {
  for (const c of closers) await c();
});

describe('生产配置下没有替身（001 T058、SC-006）', () => {
  it('组装 003、004、005 与 001 的依赖后替身登记表为空；DEV_STORE_BINDINGS 会被发现', async () => {
    clearStubRegistryForTest();
    const ingest = createIngestDeps(PROD_ENV);
    const profit = createProfitDeps(ingest);
    createCostDeps(ingest, PROD_ENV, { missing: profitMissingCostProvider(profit) });
    createProviders(ingest.db, ingest.redis);
    // 业务接口的身份解析不打开开发替身
    await expect(resolveRequestUser({ db: ingest.db, devAuth: false }, { authorization: null, cookie: null })).rejects.toMatchObject({ status: 401 });
    closers.push(() => (ingest.queue as unknown as { close(): Promise<void> }).close(), () => ingest.redis.quit(), () => ingest.db.$disconnect());
    expect(listStubs()).toEqual([]);
    expect(() => assertNoStubsInProduction('production')).not.toThrow();

    const dev = createIngestDeps({ ...PROD_ENV, DEV_STORE_BINDINGS: '[]' });
    closers.push(() => (dev.queue as unknown as { close(): Promise<void> }).close(), () => dev.redis.quit(), () => dev.db.$disconnect());
    expect(() => assertNoStubsInProduction('production')).toThrow(/InMemoryStoreBindingLookup/);
    clearStubRegistryForTest();
  });
});
