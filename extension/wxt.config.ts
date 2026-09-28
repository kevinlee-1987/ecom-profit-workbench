import { readFileSync } from 'node:fs';
import { defineConfig } from 'wxt';
import { ADAPTER_HOSTS } from './src/adapters/hosts';

/**
 * 插件构建配置（002 research R1、R12）。
 * - 权限只有 storage、alarms、scripting；不申请 downloads、tabs、cookies、notifications、<all_urls>（FR-020，tests/unit/manifest.test.ts 断言）
 * - host_permissions = 适配器声明的平台域名 + 本产品的服务端域名
 * - externally_connectable 只允许本产品的网页（/extension/connect 把设备令牌交给插件，research R9）
 *
 * 模式：
 * - development（`wxt`）：服务端 http://localhost:3000
 * - e2e（`wxt build --mode e2e`）：服务端 http://localhost:3100，模拟拼多多后台 http://localhost:3299（tests/mock-pdd）、
 *   模拟淘宝后台 http://localhost:3298（tests/mock-taobao，009）
 * - production：必须用环境变量 VITE_API_ORIGIN 给出 https 地址
 * 开发和 e2e 构建带固定的公钥 `key`，插件 ID 固定（服务端 EXTENSION_ID_ALLOWLIST 要登记这个 ID）；生产构建不带，由商店分配。
 */
const MOCK_PDD_ORIGIN = 'http://localhost:3299';
const MOCK_TAOBAO_ORIGIN = 'http://localhost:3298';

function apiOrigin(mode: string): string {
  const fromEnv = process.env['VITE_API_ORIGIN'];
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  if (mode === 'e2e') return 'http://localhost:3100';
  if (mode === 'development') return 'http://localhost:3000';
  // 生产构建没有设置时用占位地址，build:before 钩子会拒绝构建（wxt prepare、单元测试不受影响）
  return PLACEHOLDER_API;
}
const PLACEHOLDER_API = 'https://api.invalid';

function devKey(): string {
  const raw = readFileSync(new URL('./tests/e2e/dev-extension-key.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { key: string }).key;
}

export default defineConfig({
  srcDir: 'src',
  outDir: 'build',
  modules: ['@wxt-dev/module-react'],
  // 一律显式 import，不用自动导入的全局变量
  imports: false,
  hooks: {
    'build:before': (wxt) => {
      if (apiOrigin(wxt.config.mode) === PLACEHOLDER_API) throw new Error('生产构建必须设置 VITE_API_ORIGIN（本产品服务端的 https 地址）');
    },
  },
  vite: (env) => ({
    define: {
      'import.meta.env.VITE_API_ORIGIN': JSON.stringify(apiOrigin(env.mode)),
    },
  }),
  manifest: ({ mode }) => {
    const api = apiOrigin(mode);
    if (mode === 'production' && !api.startsWith('https://')) throw new Error('VITE_API_ORIGIN 必须是 https 地址');
    const test = mode === 'e2e' || mode === 'development';
    return {
      name: '电商利润助手',
      description: '只读同步你自己店铺的报表，在本地去掉买家姓名、电话和地址后上传，用来计算每个商品和推广计划是否赚钱。',
      minimum_chrome_version: '116',
      permissions: ['storage', 'alarms', 'scripting'],
      host_permissions: [...ADAPTER_HOSTS, ...(test ? [`${MOCK_PDD_ORIGIN}/*`, `${MOCK_TAOBAO_ORIGIN}/*`] : []), `${api}/*`],
      externally_connectable: { matches: [`${api}/*`] },
      action: { default_title: '电商利润助手' },
      ...(test ? { key: devKey() } : {}),
    };
  },
});
