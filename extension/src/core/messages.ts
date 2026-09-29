import type { StoreBinding } from '../storage/types';
import type { DetectedStore, Platform } from './adapter';
import type { BindOutcome } from './binding';
import type { StatusView } from './status';

/**
 * 弹出面板与 Service Worker 之间的消息。平台适配器只在 Service Worker 中注册，
 * 面板不直接访问平台后台，也不直接改任务状态，一律发消息给 Service Worker。
 * 009：绑定、同步、重试都带上平台（面板按平台分组显示）。
 */
export type PopupRequest =
  | { type: 'STATE' }
  | { type: 'LOGIN' }
  | { type: 'LOGOUT' }
  | { type: 'BIND'; platform: Platform }
  | { type: 'TRANSFER'; platform: Platform }
  | { type: 'SYNC_NOW'; platform: Platform }
  | { type: 'RETRY_KIND'; platform: Platform; key: string };

/** 一个平台的面板：识别到的店铺、绑定、同步状态和提醒 */
export interface PlatformPanel {
  platform: Platform;
  label: string;
  /** 主登录范围的登录状态（识别店铺用的后台） */
  login: { state: 'OK' } | { state: 'EXPIRED'; loginUrl: string } | null;
  detected: DetectedStore | null;
  /** 识别到的店铺的显示名：按店铺类型（淘宝 / 天猫），没有店铺类型时为平台名 */
  storeLabel: string;
  binding: StoreBinding | null;
  /** 这个平台绑定过店铺（当前登录的不一定是那家） */
  hasBindings: boolean;
  status: StatusView;
}

export interface PopupState {
  loggedIn: boolean;
  /** 当前构建有没有可用的平台适配器（真实平台的适配器等 M0） */
  adapterReady: boolean;
  readOnlyMember: boolean;
  platforms: PlatformPanel[];
}

export type PopupResponse = { ok: true; state: PopupState; bind?: BindOutcome; notice?: string } | { ok: false; message: string };
