import type { StripRule } from './strip';

/**
 * 平台适配器接口（002 contracts/platform-adapter.md，宪章原则 V）：同步引擎只通过这个接口和平台交互，
 * 新增平台 = 新增适配器 + 注册，不在引擎里写平台 if-else。
 */
export type ReportKind = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';
/** 已支持的平台（009：天猫店属于淘宝平台，用店铺类型区分） */
export const PLATFORMS = ['PDD', 'TAOBAO'] as const;
export type Platform = (typeof PLATFORMS)[number];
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
}

export interface RealtimePromo {
  date: string;
  plans: Array<{ planId: string; planName: string; planType: string; spend: string; gmv: string }>;
}

export type PollResult = { state: 'PENDING' } | { state: 'READY'; downloadRef: string } | { state: 'FAILED'; code: string };

export interface PlatformAdapter {
  platform: Platform;
  /** 采集逻辑有变化时升级；错误上报中会带上 */
  adapterVersion: string;
  /** 登录页（登录过期提醒里的跳转地址） */
  loginUrl: string;
  /** 当前浏览器登录着哪家店；未登录时返回 null。结果缓存不超过 1 分钟（约束 3） */
  detectStore(): Promise<DetectedStore | null>;
  checkLogin(): Promise<{ state: 'OK' } | { state: 'EXPIRED'; loginUrl: string }>;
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

export const ADAPTER_ERROR_CODES = ['LOGIN_EXPIRED', 'RATE_LIMITED', 'EXPORT_TIMEOUT', 'ENTRY_CHANGED', 'TRANSPORT_REJECTED', 'NETWORK'] as const;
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

let current: PlatformAdapter | null = null;
/** 每个浏览器环境只采集一个平台（MVP 只有拼多多） */
export function registerAdapter(a: PlatformAdapter | null): void {
  current = a;
}
export function getAdapter(): PlatformAdapter | null {
  return current;
}
