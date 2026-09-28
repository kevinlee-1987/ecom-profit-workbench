/**
 * 插件端到端测试数据（002 T016 / T021，extension/tests/e2e/global-setup.ts 调用）：
 *   tsx scripts/e2e-extension-seed.ts <输出文件>
 * - owner：新注册的卖家（内测套餐），没有任何店铺；另有一名只读成员 viewer（001 403 FORBIDDEN_ROLE）
 * - sellers：每个测试文件各用一个新卖家（绑定每人每小时最多 10 次，001 FR-016）
 * - other：另一个租户，已经绑定了模拟店铺 MOCK-TAKEN（用来测试「已被其他账号绑定 → 确认后转移」）
 * - free：免费版租户，已经有 1 家店（再绑定时 403 PLAN_LIMIT）
 * 所有会话都输出给 e2e 写成 localhost 上的 Cookie。
 */
import { writeFileSync } from 'node:fs';
import { createSession } from '../src/auth/session.js';
import { bindStore } from '../src/tenancy/store.js';
import { makeDashEnv } from '../tests/fixtures/dashboard/builders.js';
import { closeShared, login, randomPhone } from '../tests/integration/auth/helpers.js';

const out = process.argv[2];
if (!out) throw new Error('用法：e2e-extension-seed.ts <输出文件>');
if (!/_e2e$/.test(new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/').pathname)) throw new Error('只能向 _e2e 数据库写入测试数据');

const owner = await makeDashEnv(0);
const viewer = await login(owner.auth, randomPhone());
await owner.deps.db.membership.create({ data: { tenantId: owner.tenantId, userId: viewer.user.id, role: 'VIEWER' } });
const viewerSid = (await createSession(owner.deps.db, { userId: viewer.user.id, activeTenantId: owner.tenantId })).token;

const sellers: string[] = [];
for (let i = 0; i < 5; i++) {
  const env = await makeDashEnv(0);
  sellers.push((await createSession(env.deps.db, { userId: env.who.userId, activeTenantId: env.tenantId })).token);
}

const other = await makeDashEnv(0);
await bindStore({ db: other.deps.db, redis: other.auth.deps.redis }, { ...other.who, role: 'OWNER' }, { platform: 'PDD', platformStoreId: 'MOCK-TAKEN', storeName: '已被绑定的模拟店' });

const free = await makeDashEnv(1, { plan: 'FREE' });
await free.deps.db.tenantPlan.deleteMany({ where: { tenantId: free.tenantId, planCode: { not: 'FREE' } } });

const sid = async (env: Awaited<ReturnType<typeof makeDashEnv>>) => (await createSession(env.deps.db, { userId: env.who.userId, activeTenantId: env.tenantId })).token;
writeFileSync(
  out,
  JSON.stringify(
    {
      owner: { tenantId: owner.tenantId, sid: await sid(owner), viewerSid },
      sellers,
      other: { tenantId: other.tenantId, sid: await sid(other) },
      free: { tenantId: free.tenantId, sid: await sid(free) },
    },
    null,
    2,
  ),
);
await closeShared();
