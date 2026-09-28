import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, type Page } from '@playwright/test';
import { AUTH_DIR, SEED_FILE } from './env.js';

/** globalSetup 写入的测试数据（server/tests/fixtures/dashboard/seed.ts 的 E2eSeed） */
export interface Seed {
  a: { tenantId: string; ownerSid: string; viewerSid: string; stores: string[] };
  b: { tenantId: string; ownerSid: string; stores: string[] };
  c: { tenantId: string; ownerSid: string; stores: string[] };
  /** 009：拼多多、淘宝、天猫各一家店 */
  d: { tenantId: string; ownerSid: string; stores: string[] };
  operator: { opSid: string };
}

export type Role = 'ownerA' | 'viewerA' | 'ownerB' | 'ownerC' | 'ownerD' | 'operator';
export const authState = (role: Role) => join(AUTH_DIR, `${role}.json`);

export const test = base.extend<{ seed: Seed }>({
  // eslint-disable-next-line no-empty-pattern
  seed: async ({}, use) => use(JSON.parse(readFileSync(SEED_FILE, 'utf8')) as Seed),
});
export { expect } from '@playwright/test';
export { BASE_URL as BASE } from './env.js';

/** 用 Cookie 清空看板偏好，避免上一个用例的店铺选择影响默认值 */
export async function clearPrefs(page: Page): Promise<void> {
  await page.context().clearCookies({ name: 'dash_pref' });
}
