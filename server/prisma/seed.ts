import { ensurePlans } from '../src/tenancy/plans.js';
import { createDb } from '../src/shared/db.js';

/** 套餐种子数据（001 T013）：pnpm --filter server exec tsx prisma/seed.ts，或由 worker 启动时自动执行 */
const db = createDb();
await ensurePlans(db);
await db.$disconnect();
console.log('plans seeded');
