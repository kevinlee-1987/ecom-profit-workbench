import { defineConfig } from 'vitest/config';

// web 的 Route Handler 测试：连接测试用的 Postgres / Redis / MinIO（与 server 集成测试相同，见 server/.env.example）
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgresql://pdd:pdd@127.0.0.1:55532/pdd_test',
      REDIS_URL: process.env.REDIS_URL_TEST ?? 'redis://127.0.0.1:56479',
      S3_ENDPOINT: 'http://127.0.0.1:59000',
      S3_BUCKET: 'pdd-raw-test',
      S3_REGION: 'ap-hongkong',
      S3_ACCESS_KEY: 'pddminio',
      S3_SECRET_KEY: 'pddminio-secret',
      S3_FORCE_PATH_STYLE: 'true',
      MAX_UPLOAD_MB: '1',
      ADMIN_TOKEN: 'test-admin-token-0123456789',
      // 测试中显式打开开发身份替身（Bearer dev:<tenantId>:<userId>），生产环境无效
      DEV_AUTH: '1',
      DEV_STORE_BINDINGS: JSON.stringify([
        { storeId: 'web-s1', tenantId: 'webT1', platform: 'PDD', platformStoreId: 'PDD-WEB-1', status: 'ACTIVE', syncEnabled: true },
      ]),
    },
  },
});
