import { safeMarker, type Platform, type SyncStep } from './adapter';
import { api, type SyncRound } from './api-client';
import { log } from './log';
import { pluginVersion } from './version';

/**
 * 采集错误上报与同步轮次统计（002 T014、contracts/server-api.md）。
 * 上报的内容只有类别、步骤、错误码、版本和 pageMarker（接口路径），**不包含任何报表内容**；
 * pageMarker 在客户端先校验，不合法的改为 `invalid`（服务端还会再校验一次）。
 * 上报失败只记日志，不影响同步。
 */
export type ReportKindOrRealtime = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT' | 'PROMO_REALTIME';

/** 服务端 collect-errors 接受的错误码 */
export const COLLECT_CODES = [
  'LOGIN_EXPIRED',
  'RATE_LIMITED',
  'EXPORT_TIMEOUT',
  'ENTRY_CHANGED',
  'TRANSPORT_REJECTED',
  'NETWORK',
  'FILE_TOO_LARGE',
  'SELF_CHECK_FAILED',
  'PII_DETECTED',
  'STORE_MISMATCH',
  'STORE_BINDING_MISMATCH',
  'QUOTA_EXCEEDED',
  'FORMAT_MISMATCH',
  'SERVER_ERROR',
  'RISK_CONTROL',
] as const;
export type CollectCode = (typeof COLLECT_CODES)[number];

export interface ErrorReport {
  /** 009：服务端按平台分开合并计数 */
  platform: Platform;
  storeId?: string;
  kind: ReportKindOrRealtime;
  step: SyncStep;
  code: CollectCode;
  pageMarker: string;
}

export async function report(e: ErrorReport, adapterVersion: string): Promise<void> {
  try {
    await api.collectError({
      platform: e.platform,
      ...(e.storeId ? { storeId: e.storeId } : {}),
      kind: e.kind,
      step: e.step,
      code: e.code,
      pluginVersion: pluginVersion(),
      adapterVersion: adapterVersion.slice(0, 32),
      pageMarker: safeMarker(e.pageMarker),
    });
  } catch (err) {
    log('warn', { event: 'collect-error.failed', kind: e.kind, code: err instanceof Error ? err.name : 'unknown' });
  }
}

export type RoundOutcome = 'DONE' | 'FAILED' | 'SKIPPED_LOGIN' | 'PAUSED_FORMAT' | 'REJECTED' | 'ABORTED_STORE_CHANGED';

export async function reportRound(r: Omit<SyncRound, 'pluginVersion' | 'items'> & { items: Array<{ kind: string; subKind?: string; outcome: RoundOutcome; code?: CollectCode }> }): Promise<void> {
  try {
    await api.syncRound({ ...r, pluginVersion: pluginVersion(), items: r.items.slice(0, 200) });
  } catch (err) {
    log('warn', { event: 'sync-round.failed', storeId: r.storeId, code: err instanceof Error ? err.name : 'unknown' });
  }
}
