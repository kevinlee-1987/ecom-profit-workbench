import { browser } from 'wxt/browser';
import { getLocal } from '../storage/local';
import type { BackfillProgress, SchedulerState } from '../storage/types';
import { scopeInfo, scopeOf, targetKey, type PlatformAdapter } from './adapter';
import { ACTIVE_STATES, gaveUp, listJobs, type StoredJob } from './jobs';
import { kindKey } from './pauses';
import { isUploadBlocked } from './remote-config';
import { DEFAULT_REMOTE_CONFIG } from '../storage/types';
import { daysBetween } from './sync-plan';

/**
 * 同步状态（002 T031、FR-017、data-model §A StatusView）：从任务表和调度状态推导，不单独存。
 * 角标：有需要卖家处理的提醒显示「!」，同步中显示「…」，其他情况为空。
 */
export const KIND_LABEL: Record<string, string> = {
  ORDER: '订单',
  'BILL:FUND_DETAIL': '资金明细',
  'BILL:RECONCILIATION': '对账单',
  'PROMO:FULL_SITE': '全站推广',
  'PROMO:SEARCH': '搜索推广',
  'PROMO:SCENE': '场景推广',
  PRODUCT: '商品数据',
  // 没有子类的平台（009：淘宝在 M0 前不分子类）
  BILL: '资金账单',
  PROMO: '推广报表',
};

/** 卖家能读懂的原因（不含任何技术细节） */
export const REASON: Record<string, string> = {
  LOGIN_EXPIRED: '平台后台登录已过期',
  RATE_LIMITED: '平台提示操作太频繁，稍后自动重试',
  EXPORT_TIMEOUT: '平台生成报表超时，稍后自动重试',
  EXPORT_FAILED: '平台生成报表失败，稍后自动重试',
  ENTRY_CHANGED: '平台后台可能改版了，已暂停这一类，等插件更新',
  RISK_CONTROL: '平台要求安全验证，请到后台手动完成验证后点「重试」',
  TRANSPORT_REJECTED: '平台拒绝了后台请求',
  NETWORK: '网络不稳定，稍后自动重试',
  SELF_CHECK_FAILED: '报表格式变化，已暂停该类同步',
  PII_DETECTED: '服务器发现报表里仍有买家信息，已暂停这一类，请更新插件',
  STORE_MISMATCH: '当前登录的店铺与绑定的店铺不一致',
  STORE_BINDING_MISMATCH: '当前登录的店铺与绑定的店铺不一致',
  SYNC_PAUSED: '这家店铺的同步已在网页上暂停（已解绑或超出套餐店铺数）',
  QUOTA_EXCEEDED: '同步次数超出套餐额度，稍后自动重试',
  FILE_TOO_LARGE: '报表文件太大，无法上传',
  SERVER_ERROR: '服务器暂时处理失败，稍后自动重试',
  UNREADABLE: '服务器无法读取这个报表，已暂停这一类',
  UPGRADE_REQUIRED: '插件版本过低，请升级后再同步',
  NOT_LOGGED_IN: '请重新登录插件',
  FORBIDDEN_ROLE: '当前账号是只读成员，请让管理员连接插件',
  UNEXPECTED: '同步出错，稍后自动重试',
};
export const reasonOf = (code: string | undefined): string => (code ? (REASON[code] ?? '同步失败，稍后自动重试') : '');

export interface KindStatus {
  key: string;
  label: string;
  lastSuccessAt: string | null;
  lastRowCount: number | null;
  /** 最近一次的结果 */
  last: { state: string; at: string; reason: string; sellerMessage: string | null } | null;
  running: boolean;
  paused: { reason: string } | null;
  consecutiveFailures: number;
}

export type AlertKind = 'LOGIN_EXPIRED' | 'UPGRADE_REQUIRED' | 'READ_ONLY' | 'STORE_PAUSED' | 'KIND_PAUSED' | 'REPEATED_FAILURE';
export interface StatusAlert {
  kind: AlertKind;
  message: string;
  /** 可以重试的类别（targetKey） */
  retryKey?: string;
  loginUrl?: string;
  /** 链接的文字，默认「去登录」 */
  linkText?: string;
}

export interface StatusView {
  kinds: KindStatus[];
  /** 有任何进行中的任务（含回填） */
  syncing: boolean;
  /** 有进行中的日常、手动或推广同步（回填不算）：此时「立即同步」不可点 */
  roundRunning: boolean;
  alerts: StatusAlert[];
  badge: '!' | '…' | '';
  backfill: { doneDays: number; totalDays: number } | null;
}

export const FAILURE_ALERT_THRESHOLD = 3;

/** 最近一次成功之后，这一类连续失败的次数（每次重试都算一次） */
function consecutiveFailures(jobs: StoredJob[]): number {
  let n = 0;
  for (const j of jobs) {
    if (j.state === 'DONE') break;
    if (j.state === 'FAILED') n += j.attempts;
    else if (j.state === 'REJECTED') n += 1;
  }
  return n;
}

function backfillOf(list: BackfillProgress[], storeId: string): StatusView['backfill'] {
  const mine = list.filter((b) => b.storeId === storeId);
  if (mine.length === 0) return null;
  // 进度按最慢的一类计：所有类别都覆盖到的天数
  const total = Math.max(...mine.map((b) => daysBetween(b.targetFrom, b.targetTo)));
  const done = Math.min(...mine.map((b) => b.doneRanges.reduce((s, [f, t]) => s + daysBetween(f, t), 0)));
  return { doneDays: Math.min(done, total), totalDays: total };
}

/** 构建状态需要的平台信息（适配器本身就满足） */
export type StatusSource = Pick<PlatformAdapter, 'platform' | 'label' | 'loginUrl' | 'loginScopes' | 'primaryLoginScope' | 'targets'>;

/** 一个平台的同步状态：登录提醒按这个平台的各个登录范围给出入口（009 research R8） */
export async function buildStatus(src: StatusSource, storeId: string | null, sched?: SchedulerState): Promise<StatusView> {
  const s = sched ?? (await getLocal('scheduler'));
  const targets = src.targets();
  const alerts: StatusAlert[] = [];
  for (const [key, login] of Object.entries(s.platformLogins)) {
    const [platform, scope = ''] = key.split('/');
    if (platform !== src.platform || login.state !== 'EXPIRED') continue;
    const info = scopeInfo(src, scope);
    alerts.push({ kind: 'LOGIN_EXPIRED', message: `${info.label}登录已过期，登录后会自动继续同步`, loginUrl: login.loginUrl ?? info.loginUrl });
  }
  if (isUploadBlocked(s.remoteConfig ?? DEFAULT_REMOTE_CONFIG)) alerts.push({ kind: 'UPGRADE_REQUIRED', message: '插件版本过低，已停止上传，请升级插件' });
  if (s.readOnlyMember) alerts.push({ kind: 'READ_ONLY', message: '当前账号是只读成员，请让管理员连接插件' });

  if (!storeId) return { kinds: [], syncing: false, roundRunning: false, alerts, badge: alerts.length > 0 ? '!' : '', backfill: null };

  if (s.pausedStores[storeId]) alerts.push({ kind: 'STORE_PAUSED', message: reasonOf(s.pausedStores[storeId]?.code) });
  const jobs = (await listJobs((j) => j.storeId === storeId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const kinds: KindStatus[] = targets.map((t) => {
    const key = targetKey(t.target);
    const mine = jobs.filter((j) => targetKey(j) === key && j.state !== 'SPLIT');
    const done = mine.find((j) => j.state === 'DONE');
    const latest = mine.find((j) => !ACTIVE_STATES.includes(j.state));
    const pause = s.pausedKinds[kindKey(storeId, t.target.kind, t.target.subKind)];
    const k: KindStatus = {
      key,
      label: KIND_LABEL[key] ?? key,
      lastSuccessAt: done?.updatedAt ?? null,
      lastRowCount: done?.result?.rowCount ?? null,
      last: latest ? { state: latest.state, at: latest.updatedAt, reason: latest.state === 'DONE' ? '' : reasonOf(latest.errorCode), sellerMessage: latest.result?.sellerMessage ?? null } : null,
      running: mine.some((j) => ACTIVE_STATES.includes(j.state)),
      paused: pause ? { reason: reasonOf(pause.code.split(':')[0]) } : null,
      consecutiveFailures: consecutiveFailures(mine),
    };
    // 平台要求安全验证：附上这一类所用后台的入口，卖家验证后点「重试」
    const risk = pause?.code === 'RISK_CONTROL' ? { loginUrl: scopeInfo(src, scopeOf(src, t)).loginUrl, linkText: '去后台验证' } : {};
    if (k.paused) alerts.push({ kind: 'KIND_PAUSED', message: `${k.label}：${k.paused.reason}`, retryKey: key, ...risk });
    else if (k.consecutiveFailures >= FAILURE_ALERT_THRESHOLD || (latest && gaveUp(latest))) alerts.push({ kind: 'REPEATED_FAILURE', message: `${k.label}连续同步失败：${k.last?.reason ?? ''}`, retryKey: key });
    return k;
  });
  const syncing = jobs.some((j) => ACTIVE_STATES.includes(j.state));
  const roundRunning = jobs.some((j) => ACTIVE_STATES.includes(j.state) && j.purpose !== 'BACKFILL');
  const badge = alerts.length > 0 ? '!' : syncing ? '…' : '';
  return { kinds, syncing, roundRunning, alerts, badge, backfill: backfillOf(await getLocal('backfill'), storeId) };
}

/** 多个平台的状态合成一个角标：任一平台有提醒为「!」，否则任一平台在同步为「…」 */
export function mergeBadges(views: readonly StatusView[]): Pick<StatusView, 'badge'> {
  const badges = views.map((v) => v.badge);
  return { badge: badges.includes('!') ? '!' : badges.includes('…') ? '…' : '' };
}

/** 更新插件图标上的角标（不申请 notifications 权限，research R12） */
export async function applyBadge(view: Pick<StatusView, 'badge'>): Promise<void> {
  await browser.action.setBadgeText({ text: view.badge });
  if (view.badge === '!') await browser.action.setBadgeBackgroundColor({ color: '#b91c1c' });
  else if (view.badge === '…') await browser.action.setBadgeBackgroundColor({ color: '#6b7280' });
}
