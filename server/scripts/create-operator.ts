/**
 * 创建运营方账号（001 T052）：
 *   pnpm --filter @pdd-profit/server exec node --experimental-strip-types scripts/create-operator.ts <用户名>
 * 密码从环境变量 OPERATOR_PASSWORD 读取（至少 12 位），不经过命令行参数，避免留在 shell 历史里。
 * TOTP 密钥只在这里打印一次，请立即用认证器 App 扫描或录入。
 */
import { createOperator } from '../src/auth/operator-auth.js';
import { loadAuthConfig } from '../src/auth/config.js';
import { otpauthUri } from '../src/auth/totp.js';
import { createDb } from '../src/shared/db.js';
import { createRedis } from '../src/shared/redis.js';

const username = process.argv[2];
const password = process.env.OPERATOR_PASSWORD ?? '';
if (!username || password.length < 12) {
  console.error('用法：OPERATOR_PASSWORD=<至少 12 位> create-operator.ts <用户名>');
  process.exit(1);
}
const db = createDb();
const redis = createRedis();
const { totpSecret } = await createOperator({ db, redis, cfg: loadAuthConfig() }, username, password);
console.log(`已创建运营方账号 ${username}`);
console.log(`TOTP 密钥（只显示这一次）：${totpSecret}`);
console.log(`认证器地址：${otpauthUri(totpSecret, username)}`);
await db.$disconnect();
redis.disconnect();
