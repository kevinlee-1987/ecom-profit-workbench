import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../../../src/shared/db.js';
import { tryLock } from '../../../src/shared/lock.js';
import { createRedis } from '../../../src/shared/redis.js';
import { TenantScopeError } from '../../../src/shared/tenant/prisma-guard.js';

const db = createDb();
const redis = createRedis();

afterAll(async () => {
  await db.$disconnect();
  redis.disconnect();
});

describe('数据库客户端与租户守卫（真实 Postgres）', () => {
  it('带 tenantId 的写入和查询正常；缺少 tenantId 的查询被守卫拦下', async () => {
    const tenantId = `t-${randomUUID()}`;
    await db.syncStatus.create({
      data: { tenantId, storeId: 's1', kind: 'ORDER', lastBatchId: 'b1', lastResult: 'SUCCEEDED' },
    });
    const rows = await db.syncStatus.findMany({ where: { tenantId } });
    expect(rows).toHaveLength(1);
    await expect(db.syncStatus.findMany({ where: { storeId: 's1' } })).rejects.toThrow(TenantScopeError);
    await db.syncStatus.deleteMany({ where: { tenantId } });
  });
});

describe('Redis 锁', () => {
  it('同一把锁只能被拿到一次，释放后可以再拿', async () => {
    const key = `lock:test:${randomUUID()}`;
    const first = await tryLock(redis, key, 5_000);
    expect(first).not.toBeNull();
    expect(await tryLock(redis, key, 5_000)).toBeNull();
    await first?.release();
    const again = await tryLock(redis, key, 5_000);
    expect(again).not.toBeNull();
    await again?.release();
  });
});
