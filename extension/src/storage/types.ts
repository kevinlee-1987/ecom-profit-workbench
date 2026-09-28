import type { Platform, ReportKind, TransportMode } from '../core/adapter';

/** 002 data-model §A：插件本地状态。本地不存任何买家个人信息 */
export interface AuthState {
  deviceToken: string;
  obtainedAt: string;
}

export interface StoreBinding {
  storeId: string;
  platform: Platform;
  /** 009：淘宝平台为 TAOBAO / TMALL；拼多多不带 */
  shopType?: string;
  platformStoreId: string;
  storeName: string;
  syncEnabled: boolean;
}

export const JOB_STATES = [
  'QUEUED',
  'EXPORT_REQUESTED',
  'WAITING_EXPORT',
  'DOWNLOADING',
  'STRIPPING',
  'UPLOADING',
  'WAITING_SERVER',
  'DONE',
  'FAILED',
  'PAUSED_FORMAT',
  'ABORTED_STORE_CHANGED',
  'SKIPPED_LOGIN',
  'REJECTED',
  'SPLIT',
] as const;
export type JobState = (typeof JOB_STATES)[number];
export type JobPurpose = 'REGULAR' | 'PROMO_HOURLY' | 'MANUAL' | 'BACKFILL';

export interface SyncJob {
  jobId: string;
  roundId: string;
  /** 009：任务所属平台，按它取适配器（旧版本存下的任务没有这个字段，读取时补为拼多多） */
  platform: Platform;
  storeId: string;
  /** 创建任务时记下的平台店铺 ID，用来核对是否串店（research R8） */
  platformStoreId: string;
  kind: ReportKind;
  subKind?: string;
  purpose: JobPurpose;
  rangeFrom: string;
  rangeTo: string;
  state: JobState;
  transport: TransportMode;
  exportTaskRef?: string;
  downloadRef?: string;
  exportRequestedAt?: string;
  attempts: number;
  nextAttemptAt: string;
  tempFileId?: string;
  batchId?: string;
  result?: { status: string; rowCount: number | null; sellerMessage: string | null };
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteConfig {
  minVersion: string;
  disabledKinds: string[];
  intervals: { regularMinMinutes: number; regularMaxMinutes: number; promoMinutes: number; realtimeMinutes: number };
}

export interface PauseInfo {
  code: string;
  at: string;
  /** 暂停时的规则版本和插件版本：任一变化后自动解除（data-model §A PAUSED_FORMAT） */
  rulesVersion: string;
  pluginVersion: string;
}

export interface SchedulerState {
  nextRegularAt: string | null;
  lastRegularAt: string | null;
  lastPromoAt: string | null;
  lastRealtimeAt: string | null;
  /** 暂停的类别：键为 `{storeId}|{targetKey}` */
  pausedKinds: Record<string, PauseInfo>;
  /** 暂停整店同步（服务端报店铺不一致时） */
  pausedStores: Record<string, { code: string; at: string }>;
  remoteConfig: RemoteConfig | null;
  remoteConfigFetchedAt: string | null;
  /** 连接插件的是只读成员（001 的 403 FORBIDDEN_ROLE）：暂停全部同步 */
  readOnlyMember: boolean;
  /** 最近一次检查平台后台登录的结果：键为 `{platform}/{loginScope}`（009 research R8） */
  platformLogins: Record<string, LoginCheck>;
  /** 下一段回填最早的开始时间（段与段之间随机间隔 20–60 秒）；没有回填时为 null */
  backfillNextAt: string | null;
  /** 店铺锁被回填或推广同步占着时，等它结束后要补做的一轮（手动优先于日常）：键为 storeId */
  pendingRounds: Record<string, { platform: Platform; purpose: 'MANUAL' | 'REGULAR' }>;
}

export interface LoginCheck {
  state: 'OK' | 'EXPIRED';
  loginUrl: string | null;
  checkedAt: string;
}
export const loginKey = (platform: Platform, scope: string): string => `${platform}/${scope}`;

export interface BackfillProgress {
  storeId: string;
  kind: ReportKind;
  subKind?: string;
  targetFrom: string;
  targetTo: string;
  doneRanges: Array<[string, string]>;
}

export interface StoreLockEntry {
  roundId: string;
  acquiredAt: string;
  purpose: JobPurpose;
}

export const DEFAULT_REMOTE_CONFIG: RemoteConfig = {
  minVersion: '0.0.0',
  disabledKinds: [],
  intervals: { regularMinMinutes: 120, regularMaxMinutes: 240, promoMinutes: 60, realtimeMinutes: 15 },
};

export const EMPTY_SCHEDULER: SchedulerState = {
  nextRegularAt: null,
  lastRegularAt: null,
  lastPromoAt: null,
  lastRealtimeAt: null,
  pausedKinds: {},
  pausedStores: {},
  remoteConfig: null,
  remoteConfigFetchedAt: null,
  readOnlyMember: false,
  platformLogins: {},
  backfillNextAt: null,
  pendingRounds: {},
};
