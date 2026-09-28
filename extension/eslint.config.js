// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * 002 T004：
 * - 禁止 any
 * - 禁止 downloads API（原始文件不经过下载目录，research R4）
 * - 只有 core/transport.ts（访问平台）和 core/api-client.ts（访问本产品服务端）可以调用 fetch；适配器必须经过 transport，
 *   这样才能统一核对允许调用的接口清单
 * - 禁止直接使用 console，日志只能经过 core/log.ts（只输出白名单字段）
 */
export default tseslint.config(
  { ignores: ['node_modules/**', 'build/**', '.wxt/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'error',
      'no-restricted-globals': ['error', { name: 'fetch', message: '平台请求经过 core/transport.ts，服务端请求经过 core/api-client.ts' }],
      'no-restricted-properties': [
        'error',
        { object: 'chrome', property: 'downloads', message: '不使用下载目录（research R4）' },
        { object: 'browser', property: 'downloads', message: '不使用下载目录（research R4）' },
      ],
    },
  },
  {
    files: ['src/core/transport.ts', 'src/core/api-client.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
);
