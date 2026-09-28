import type { StoreBinding } from '../storage/types';
import type { DetectedStore } from './adapter';
import type { BindOutcome } from './binding';
import type { StatusView } from './status';

/**
 * 弹出面板与 Service Worker 之间的消息。平台适配器只在 Service Worker 中注册，
 * 面板不直接访问平台后台，也不直接改任务状态，一律发消息给 Service Worker。
 */
export type PopupRequest =
  | { type: 'STATE' }
  | { type: 'LOGIN' }
  | { type: 'LOGOUT' }
  | { type: 'BIND' }
  | { type: 'TRANSFER' }
  | { type: 'SYNC_NOW' }
  | { type: 'RETRY_KIND'; key: string };

export interface PopupState {
  loggedIn: boolean;
  /** 当前构建有没有可用的平台适配器（拼多多适配器等 M0） */
  adapterReady: boolean;
  login: { state: 'OK' } | { state: 'EXPIRED'; loginUrl: string } | null;
  detected: DetectedStore | null;
  binding: StoreBinding | null;
  readOnlyMember: boolean;
  status: StatusView | null;
}

export type PopupResponse = { ok: true; state: PopupState; bind?: BindOutcome; notice?: string } | { ok: false; message: string };
