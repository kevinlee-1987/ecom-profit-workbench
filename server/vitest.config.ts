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
          env: {
            DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgresql://pdd:pdd@localhost:55432/pdd_test',
            REDIS_URL: process.env.REDIS_URL_TEST ?? 'redis://localhost:56379',
          },
        },
      },
    ],
  },
});
