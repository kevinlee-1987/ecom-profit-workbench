import { defineBackground } from 'wxt/utils/define-background';
import { registerAdapter } from '../core/adapter';
import { log } from '../core/log';
import { purgeExpiredTemp } from '../storage/temp-files';
import { createMockAdapter } from '../adapters/mock';

/**
 * Service Worker 入口（002）。平台适配器在这里注册：
 * - 拼多多适配器等 M0 确认后接入（T018）
 * - 开发和 e2e 构建注册对接模拟后台的测试适配器；生产构建里这段代码被整体删除（MODE 是编译期常量）
 */
export default defineBackground(() => {
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'development') registerAdapter(createMockAdapter());
  void purgeExpiredTemp().catch(() => undefined);
  log('info', { event: 'background.started' });
});
