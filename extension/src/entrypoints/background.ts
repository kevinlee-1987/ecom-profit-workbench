import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { createMockAdapter } from '../adapters/mock';
import { createMockTaobaoAdapter } from '../adapters/mock-taobao';
import { getAdapter, registerAdapter } from '../core/adapter';
import { handleExternalMessage } from '../core/auth';
import { startBackfill } from '../core/backfill';
import { setOnBound } from '../core/binding';
import { handlePopup } from '../core/controller';
import { log } from '../core/log';
import type { PopupRequest } from '../core/messages';
import { ensureAlarms, onAlarm, runAndRefresh } from '../core/scheduler';

/**
 * Service Worker 入口（002）。
 * 平台适配器在这里注册（009：按平台注册，可以同时注册几个）：拼多多、淘宝的适配器等各自的 M0 确认后接入；
 * 开发和 e2e 构建注册对接模拟后台的测试适配器，生产构建里这段代码被整体删除（MODE 是编译期常量）。
 * 所有监听器都在启动时同步注册（MV3 要求），Service Worker 被回收后由事件唤醒，从保存的状态继续。
 */
export default defineBackground(() => {
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'development') {
    registerAdapter(createMockAdapter());
    registerAdapter(createMockTaobaoAdapter());
  }

  // 绑定或转移成功后开始回填 90 天（US5）：用这家店所在平台的适配器
  setOnBound(async (b) => {
    const a = getAdapter(b.platform);
    if (a) await startBackfill(b, a);
  });

  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    // 只接受插件自己的页面（弹出面板）发来的消息
    if (sender.id !== browser.runtime.id) return undefined;
    return handlePopup(msg as PopupRequest).catch((e: unknown) => {
      log('error', { event: 'popup.failed', code: e instanceof Error ? e.name : 'unknown' });
      return { ok: false as const, message: '操作失败，请稍后重试' };
    });
  });

  // 网页 /extension/connect 把设备令牌交给插件（externally_connectable 已限制域名，这里再核对页面地址）
  browser.runtime.onMessageExternal.addListener((msg: unknown, sender) => handleExternalMessage(msg, sender.url).then((accepted) => ({ ok: accepted })));

  browser.alarms.onAlarm.addListener((alarm) => {
    void onAlarm(alarm.name).catch((e: unknown) => log('error', { event: 'alarm.failed', code: e instanceof Error ? e.name : 'unknown', state: alarm.name }));
  });

  const boot = () =>
    ensureAlarms()
      .then(() => runAndRefresh())
      .catch((e: unknown) => log('error', { event: 'boot.failed', code: e instanceof Error ? e.name : 'unknown' }));
  browser.runtime.onStartup.addListener(() => void boot());
  browser.runtime.onInstalled.addListener(() => void boot());
  // Service Worker 被唤醒（任何事件）时也继续未完成的任务
  void boot();
  log('info', { event: 'background.started' });
});
