import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { assertTenantScoped } from './tenant/prisma-guard.js';

/**
 * 创建带租户守卫的 Prisma 客户端（Prisma 7 + pg 驱动适配器）。
 * 应用代码只使用这里返回的客户端；每次模型操作前都会校验 tenantId（shared/tenant/prisma-guard）。
 */
export function createDb(connectionString: string = process.env.DATABASE_URL ?? '') {
  if (!connectionString) throw new Error('缺少 DATABASE_URL');
  const base = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  return base.$extends({
    name: 'tenant-guard',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          assertTenantScoped(model, operation, args);
          return query(args);
        },
      },
    },
  });
}

export type Db = ReturnType<typeof createDb>;
/** 事务回调中拿到的客户端 */
export type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];
