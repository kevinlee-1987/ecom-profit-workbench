import { RULE_PLATFORMS, type RulePlatform } from '@pdd-profit/platform-rules';
import type { StripRule } from './strip';

/**
 * 平台适配器接口（002 contracts/platform-adapter.md，宪章原则 V）：同步引擎只通过这个接口和平台交互，
 * 新增平台 = 新增适配器 + 注册，不在引擎里写平台 if-else。
 */
export type ReportKind = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';
/** 已支持的平台：与共享规则包的平台清单是同一份（009：天猫店属于淘宝平台，用店铺类型区分） */
export const PLATFORMS = RULE_PLATFORMS;
export type Platform = RulePlatform;
export const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);
export interface ReportTarget {
  kind: ReportKind;
  subKind?: string;
}
/** research R3：BACKGROUND = Service Worker 中静默请求；PAGE = 在不抢焦点的后台页面中发同一个请求 */
export type TransportMode = 'BACKGROUND' | 'PAGE';

export interface DetectedStore {
  platformStoreId: string;
  storeName: string;
  /** 009：淘宝平台识别到的店铺类型（TAOBAO / TMALL）；拼多多不带 */
  shopType?: string;
}

export interface TargetInfo {
  target: ReportTarget;
  /** 首选的请求方式 */
  transport: TransportMode;
  /** 后台请求被拒（TRANSPORT_REJECTED）时，是否允许改用页面请求重试 */
  allowPageFallback: boolean;
  /** 单次导出的最大天数【M0】 */
  maxRangeDays: number;
  /**
   * 009 research R8：这一类用到的登录范围（同一平台可能有几个独立登录的后台，例如淘宝卖家中心和阿里妈妈）。
   * 不填为适配器的主登录范围；某个范围登录过期时只跳过用到它的类别。
   */
  loginScope?: string;
}

export interface RealtimePromo {
  date: string;
  plans: Array<{ planId: string; planName: string; planType: string; spend: string; gmv: string }>;
}

export type PollResult = { state: 'PENDING' } | { state: 'READY'; downloadRef: string } | { state: 'FAILED'; code: string };

export interface PlatformAdapter {
  platform: Platform;
  /** 平台显示名（面板和提醒里用） */
  label: string;
  /** 店铺类型的显示名（例如 TMALL → 天猫）；没有店铺类型的平台不填，显示 label */
  shopTypeLabels?: Readonly<Record<string, string>>;
  /** 采集逻辑有变化时升级；错误上报中会带上 */
  adapterVersion: string;
  /** 登录页（登录过期提醒里的跳转地址） */
  loginUrl: string;
  /** 主登录范围（识别店铺用的那个后台）；只有一个后台的平台不用填，按 `default` */
  primaryLoginScope?: string;
  /** 主登录范围以外的登录范围：显示名（例如「阿里妈妈」）和登录入口；主登录范围不填时为「{label}后台」和 loginUrl */
  loginScopes?: Readonly<Record<string, LoginScopeInfo>>;
  /** 当前浏览器登录着哪家店；未登录时返回 null。结果缓存不超过 1 分钟（约束 3） */
  detectStore(): Promise<DetectedStore | null>;
  /** 检查某个登录范围的登录状态；不传为主登录范围 */
  checkLogin(scope?: string): Promise<{ state: 'OK' } | { state: 'EXPIRED'; loginUrl: string }>;
  targets(): TargetInfo[];
  /** 这一类报表的脱敏规则（去哪些列、地址列、定位表头的列）；拼多多的规则来自 packages/platform-rules 的 rules/pdd【M0 确认列名】。未配置时不上传 */
  stripRule(t: ReportTarget): StripRule | undefined;
  /** 以下三个方法按引擎指定的请求方式发请求（research R3）；只调用允许清单中的接口 */
  requestExport(t: ReportTarget, from: string, to: string, mode: TransportMode): Promise<{ ref: string }>;
  pollExport(t: ReportTarget, ref: string, mode: TransportMode): Promise<PollResult>;
  /** 原始字节只保存在内存中（research R4） */
  download(t: ReportTarget, downloadRef: string, mode: TransportMode): Promise<{ bytes: ArrayBuffer; format: 'csv' | 'xlsx' }>;
  fetchRealtimePromo(): Promise<RealtimePromo | null>;
}

/** RISK_CONTROL（009 research R9）：平台要求验证码、滑块或安全验证。插件不自动处理，暂停这一类，等卖家在后台手动验证后点「重试」 */
export const ADAPTER_ERROR_CODES = ['LOGIN_EXPIRED', 'RATE_LIMITED', 'EXPORT_TIMEOUT', 'ENTRY_CHANGED', 'TRANSPORT_REJECTED', 'NETWORK', 'RISK_CONTROL'] as const;
export type AdapterErrorCode = (typeof ADAPTER_ERROR_CODES)[number];

/** 出错时所在的步骤（错误上报的 step，与服务端 collect-errors 的取值一致：任务进行中的状态名） */
export const SYNC_STEPS = ['QUEUED', 'EXPORT_REQUESTED', 'WAITING_EXPORT', 'DOWNLOADING', 'STRIPPING', 'UPLOADING', 'WAITING_SERVER'] as const;
export type SyncStep = (typeof SYNC_STEPS)[number];

/** pageMarker 只能是接口路径或页面路由标识，不能包含任何报表内容（contracts/platform-adapter.md） */
export const PAGE_MARKER = /^[A-Za-z0-9/_.:#-]{1,200}$/;
export const safeMarker = (m: string): string => (PAGE_MARKER.test(m) ? m : 'invalid');

export class AdapterError extends Error {
  readonly pageMarker: string;
  constructor(
    readonly code: AdapterErrorCode,
    readonly step: SyncStep,
    pageMarker: string,
  ) {
    super(`${code} @ ${step}`);
    this.name = 'AdapterError';
    this.pageMarker = safeMarker(pageMarker);
  }
}

export const targetKey = (t: { kind: ReportKind; subKind?: string | undefined }): string => (t.subKind ? `${t.kind}:${t.subKind}` : t.kind);

export const DEFAULT_LOGIN_SCOPE = 'default';
export const primaryScope = (a: Pick<PlatformAdapter, 'primaryLoginScope'>): string => a.primaryLoginScope ?? DEFAULT_LOGIN_SCOPE;
/** 这一类用到的登录范围 */
export const scopeOf = (a: Pick<PlatformAdapter, 'primaryLoginScope'>, info: TargetInfo | undefined): string => info?.loginScope ?? primaryScope(a);
export interface LoginScopeInfo {
  label: string;
  loginUrl: string;
}
export const scopeInfo = (a: Pick<PlatformAdapter, 'label' | 'loginUrl' | 'loginScopes'>, scope: string): LoginScopeInfo => a.loginScopes?.[scope] ?? { label: `${a.label}后台`, loginUrl: a.loginUrl };

/**
 * 适配器按平台注册（009 research R7）：同一个浏览器里可以同时采集几个平台，各自识别店铺、各自同步。
 * 同一平台重复注册时后注册的替换先注册的。
 */
const registry = new Map<Platform, PlatformAdapter>();
export function registerAdapter(a: PlatformAdapter): void {
  registry.set(a.platform, a);
}
export function unregisterAdapters(): void {
  registry.clear();
}
export function getAdapter(platform: Platform): PlatformAdapter | null {
  return registry.get(platform) ?? null;
}
/** 已注册的全部适配器（按注册顺序） */
export function adapters(): PlatformAdapter[] {
  return [...registry.values()];
}
