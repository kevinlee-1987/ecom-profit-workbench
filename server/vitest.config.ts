import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { test: { name: 'golden', include: ['tests/golden/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/integration/setup/global.ts'],
          fileParallelism: false,
          // 真实 Postgres / Redis / MinIO：全量运行时单个用例偶尔超过默认的 5 秒
          testTimeout: 30_000,
          env: {
            DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgresql://pdd:pdd@127.0.0.1:55532/pdd_test',
            REDIS_URL: process.env.REDIS_URL_TEST ?? 'redis://127.0.0.1:56479',
          },
        },
      },
    ],
  },
});
