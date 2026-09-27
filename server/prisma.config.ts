import { defineConfig } from 'prisma/config';

// Prisma CLI 配置（Prisma 7）：连接串来自环境变量，未设置时使用本地开发库（见 .env.example）
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://pdd:pdd@127.0.0.1:55532/pdd_dev',
  },
});
