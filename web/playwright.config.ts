import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, E2E_ENV, MOCK_WECOM_PORT, MOCK_WECOM_URL, WEB_PORT } from './tests/e2e/env.js';

/**
 * 端到端测试（006 T002、T060，007 T052）：
 * - webServer：企业微信 mock、worker（启动前建库、迁移、清空 e2e 库）、next dev；都连 e2e 专用的数据库和 Redis
 * - globalSetup：写入测试数据，保存各角色的登录状态
 * - 两个 project：桌面 1440×900 跑全部流程；手机 390×844 只跑带 @mobile 标记的截图用例
 * 浏览器用本机安装的 Chrome（channel: chrome）；没有 Chrome 时改用 `npx playwright install chromium` 并去掉 channel。
 */
const env = { ...process.env, ...E2E_ENV } as Record<string, string>;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  use: { baseURL: BASE_URL, channel: 'chrome', locale: 'zh-CN', timezoneId: 'Asia/Shanghai', navigationTimeout: 60_000, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } }, grepInvert: /@mobile/ },
    { name: 'mobile', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 390, height: 844 }, isMobile: false, hasTouch: true }, grep: /@mobile/ },
  ],
  webServer: [
    { name: 'wecom', command: `node tests/e2e/mock-wecom.mjs ${MOCK_WECOM_PORT}`, url: `${MOCK_WECOM_URL}/_health`, reuseExistingServer: false },
    {
      name: 'worker',
      command: 'pnpm --filter @pdd-profit/server exec tsx scripts/e2e-prepare.ts && pnpm --filter @pdd-profit/server exec tsx src/worker.ts',
      wait: { stdout: /worker\.started/ },
      stdout: 'pipe',
      env,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    { name: 'web', command: `pnpm exec next dev -p ${WEB_PORT} -H 127.0.0.1`, url: `${BASE_URL}/login`, env, timeout: 180_000, reuseExistingServer: false },
  ],
});
