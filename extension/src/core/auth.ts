import { browser } from 'wxt/browser';
import { setLocal, updateLocal } from '../storage/local';
import { EMPTY_SCHEDULER } from '../storage/types';
import { API_ORIGIN } from './api-client';
import { log } from './log';

/**
 * 登录本产品账号（002 T017、research R9）：打开网页的 /extension/connect，用户登录并确认后，
 * 网页通过 chrome.runtime.sendMessage 把设备令牌交给插件。manifest 的 externally_connectable 只允许本产品域名，
 * 这里再核对一次发送方的地址，其他来源的消息一律忽略。令牌只存在 chrome.storage.local，不出现在日志里。
 */
export const CONNECT_PATH = '/extension/connect';

export function connectUrl(extensionId: string = browser.runtime.id): string {
  return `${API_ORIGIN}${CONNECT_PATH}?ext=${encodeURIComponent(extensionId)}`;
}

export async function openConnectPage(): Promise<void> {
  await browser.tabs.create({ url: connectUrl() });
}

/** 发送方必须是本产品的连接页面 */
export function isTrustedSender(senderUrl: string | undefined): boolean {
  if (!senderUrl) return false;
  try {
    const u = new URL(senderUrl);
    return u.origin === new URL(API_ORIGIN).origin && u.pathname === CONNECT_PATH;
  } catch {
    return false;
  }
}

const TOKEN = /^[A-Za-z0-9_.~-]{20,200}$/;

/** 处理网页发来的外部消息；返回是否接受 */
export async function handleExternalMessage(message: unknown, senderUrl: string | undefined, now: Date = new Date()): Promise<boolean> {
  if (!isTrustedSender(senderUrl)) {
    log('warn', { event: 'auth.untrusted-sender' });
    return false;
  }
  const m = message as { type?: unknown; token?: unknown } | null;
  if (m?.type !== 'DEVICE_TOKEN' || typeof m.token !== 'string' || !TOKEN.test(m.token)) return false;
  await setLocal('auth', { deviceToken: m.token, obtainedAt: now.toISOString() });
  // 换了账号：旧账号的绑定缓存和「只读成员」标记作废
  await setLocal('bindings', []);
  await updateLocal('scheduler', (s) => ({ ...s, readOnlyMember: false, pausedStores: {} }));
  log('info', { event: 'auth.connected' });
  return true;
}

/** 退出登录：清空令牌和绑定缓存（不影响服务端的设备记录，用户可以在网页上撤销） */
export async function logout(): Promise<void> {
  await setLocal('auth', null);
  await setLocal('bindings', []);
  await updateLocal('scheduler', (s) => ({ ...EMPTY_SCHEDULER, remoteConfig: s.remoteConfig, remoteConfigFetchedAt: s.remoteConfigFetchedAt }));
}
