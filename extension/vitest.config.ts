import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

/** 单元测试：WxtVitest 提供内存中的 browser API（fakeBrowser）；IndexedDB 用 fake-indexeddb */
export default defineConfig({
  plugins: [WxtVitest()],
  define: { 'import.meta.env.VITE_API_ORIGIN': JSON.stringify('http://localhost:3100') },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    environment: 'node',
    // 多个测试文件都在 3299 端口启动模拟后台，不能并行
    fileParallelism: false,
  },
});
