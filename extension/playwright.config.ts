import { defineConfig } from '@playwright/test';
import { E2E_ENV } from '../web/tests/e2e/env';
import { API_PORT, EXTENSION_ID, MOCK_PDD_PORT, MOCK_TAOBAO_PORT } from './tests/e2e/env';

/**
 * 插件端到端测试（002 T003、T016、T021）：
 * - webServer：模拟拼多多后台（3299）、模拟淘宝后台（3298，009）、服务端 worker（启动前建库、迁移、清空 e2e 库，与 web 的 e2e 共用 pdd_e2e，不能同时跑）、
 *   next dev（3100，监听所有地址：插件访问的是 http://localhost:3100）
 * - globalSetup：构建 e2e 版插件（固定插件 ID，服务端白名单登记这个 ID），写入测试数据
 * - 浏览器：Playwright 自带的 Chromium（品牌版 Chrome 137 起不再支持 --load-extension）；首次运行前 `pnpm exec playwright install chromium`
 */
const env = {
  ...process.env,
  ...E2E_ENV,
  PUBLIC_ORIGIN: `http://localhost:${API_PORT}`,
  APP_BASE_URL: `http://localhost:${API_PORT}`,
  EXTENSION_ID_ALLOWLIST: EXTENSION_ID,
} as Record<string, string>;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  use: { locale: 'zh-CN', timezoneId: 'Asia/Shanghai', trace: 'retain-on-failure' },
  webServer: [
    { name: 'mock-pdd', command: `node tests/mock-pdd/main.ts`, url: `http://localhost:${MOCK_PDD_PORT}/page`, env: { MOCK_PDD_PORT: String(MOCK_PDD_PORT) }, reuseExistingServer: false },
    { name: 'mock-taobao', command: `node tests/mock-taobao/main.ts`, url: `http://localhost:${MOCK_TAOBAO_PORT}/page`, env: { MOCK_TAOBAO_PORT: String(MOCK_TAOBAO_PORT) }, reuseExistingServer: false },
    {
      name: 'worker',
      command: 'pnpm --filter @pdd-profit/server exec tsx scripts/e2e-prepare.ts && pnpm --filter @pdd-profit/server exec tsx src/worker.ts',
      wait: { stdout: /worker\.started/ },
      stdout: 'pipe',
      env,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    { name: 'web', command: `pnpm --filter @pdd-profit/web exec next dev -p ${API_PORT}`, url: `http://localhost:${API_PORT}/login`, env, timeout: 180_000, reuseExistingServer: false },
  ],
});
