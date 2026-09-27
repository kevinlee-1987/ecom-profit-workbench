/**
 * 端到端测试环境准备（006 T002）：创建并迁移 e2e 专用数据库，清空全部数据和 Redis，之后才启动 worker。
 *   DATABASE_URL=…/pdd_e2e REDIS_URL=…/2 tsx scripts/e2e-prepare.ts
 * 只接受库名以 _e2e 结尾、Redis 库号不为 0 的地址，防止误清开发或集成测试的数据。
 */
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createRedis } from '../src/shared/redis.js';

const dbUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/');
const name = dbUrl.pathname.slice(1);
if (!/^[a-z0-9_]+_e2e$/.test(name)) throw new Error(`e2e 只能使用库名以 _e2e 结尾的数据库，当前：${name || '（空）'}`);
const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://invalid/');
if (!/^\/[1-9]\d*$/.test(redisUrl.pathname)) throw new Error('e2e 的 REDIS_URL 必须指定非 0 的库号，例如 redis://127.0.0.1:56479/2');

const adminUrl = new URL(dbUrl);
adminUrl.pathname = '/postgres';
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${name}"`);
await admin.end();

execSync('pnpm exec prisma migrate deploy', { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit', env: process.env });

const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
const tables = await db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'");
if (tables.rows.length > 0) await db.query(`TRUNCATE ${tables.rows.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
await db.end();

const redis = createRedis();
await redis.flushdb();
redis.disconnect();
console.log(`e2e 环境已就绪：${name}（${tables.rows.length} 张表已清空）`);
