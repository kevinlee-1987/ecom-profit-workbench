import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTH_DIR, E2E_ENV, SEED_FILE } from './env.js';
import type { Seed } from './fixtures.js';

/** webServer 启动后运行：写入测试数据（server/tests/fixtures/dashboard/seed.ts），为每个角色保存只含 sid 的登录状态 */
export default function globalSetup(): void {
  mkdirSync(AUTH_DIR, { recursive: true });
  execSync(`pnpm --filter @pdd-profit/server exec tsx scripts/e2e-seed.ts "${SEED_FILE}"`, { stdio: 'inherit', env: { ...process.env, ...E2E_ENV } });
  const seed = JSON.parse(readFileSync(SEED_FILE, 'utf8')) as Seed;
  const state = (sid: string, name = 'sid') => ({ cookies: [{ name, value: sid, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const }], origins: [] });
  for (const [name, sid] of Object.entries({ ownerA: seed.a.ownerSid, viewerA: seed.a.viewerSid, ownerB: seed.b.ownerSid, ownerC: seed.c.ownerSid, ownerD: seed.d.ownerSid })) {
    writeFileSync(join(AUTH_DIR, `${name}.json`), JSON.stringify(state(sid)));
  }
  writeFileSync(join(AUTH_DIR, 'operator.json'), JSON.stringify(state(seed.operator.opSid, 'op_sid')));
}
