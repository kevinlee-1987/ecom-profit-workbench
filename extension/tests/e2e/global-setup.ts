import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { E2E_ENV } from '../../../web/tests/e2e/env';
import { SEED_FILE } from './env';

/** webServer 启动后运行：构建 e2e 版插件，写入测试数据（server/scripts/e2e-extension-seed.ts） */
export default function globalSetup(): void {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  execSync('pnpm exec wxt build --mode e2e', { cwd: root, stdio: 'inherit' });
  execSync(`pnpm --filter @pdd-profit/server exec tsx scripts/e2e-extension-seed.ts "${SEED_FILE}"`, { stdio: 'inherit', env: { ...process.env, ...E2E_ENV } });
}
