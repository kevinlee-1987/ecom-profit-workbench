/**
 * 写入端到端测试数据并把会话令牌等输出为 JSON（web/tests/e2e/global-setup.ts 调用）：
 *   tsx scripts/e2e-seed.ts <输出文件>
 */
import { writeFileSync } from 'node:fs';
import { seedE2e } from '../tests/fixtures/dashboard/seed.js';
import { closeShared } from '../tests/integration/auth/helpers.js';

const out = process.argv[2];
if (!out) throw new Error('用法：e2e-seed.ts <输出文件>');
if (!/_e2e$/.test(new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/').pathname)) throw new Error('只能向 _e2e 数据库写入测试数据');
writeFileSync(out, JSON.stringify(await seedE2e(), null, 2));
await closeShared();
