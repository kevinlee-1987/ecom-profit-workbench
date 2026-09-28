import { browser } from 'wxt/browser';
import { getLocal, updateLocal } from '../storage/local';
import type { SchedulerState } from '../storage/types';
import { purgeExpiredTemp } from '../storage/temp-files';
import { continueBackfill } from './backfill';
import { refreshBindings } from './binding';
import { cleanupFinished, isOpen, listJobs } from './jobs';
import { log } from './log';
import { syncRealtimePromo } from './realtime';
import { currentConfig, refreshRemoteConfig } from './remote-config';
import { applyBadge, buildStatus, mergeBadges } from './status';
import { adapters, getAdapter, isPlatform } from './adapter';
import { pump, realClock, recordLogin, startRounds, type Clock } from './sync-runner';

/**
 * 调度（002 T027、research R7）：
 * - `sync-regular`：日常同步；每次执行后按远程配置的 2–4 小时随机间隔重新设置（一次性闹钟）
 * - `sync-promo`：推广报表，每 60 分钟
 * - `promo-realtime`：今日实时推广花费，每 15 分钟
 * - `tick`：有未结束的任务或回填时每 1 分钟，推动任务往下走
 * 浏览器休眠错过多次闹钟时，Chrome 只触发一次（US3-2）；同一店铺同一时刻只有一轮（店铺锁，FR-015）。
 * 插件启动或电脑唤醒时，如果已经过了应同步的时间，5 分钟内补一次。
 */
export const ALARMS = { regular: 'sync-regular', promo: 'sync-promo', realtime: 'promo-realtime', tick: 'tick' } as const;
export const CATCH_UP_MS = 60_000;

/** 下一次日常同步的间隔：远程配置的最短到最长之间随机 */
export async function nextRegularDelayMs(rand: () => number = Math.random): Promise<number> {
  const { regularMinMinutes, regularMaxMinutes } = (await currentConfig()).intervals;
  return Math.round((regularMinMinutes + rand() * Math.max(0, regularMaxMinutes - regularMinMinutes)) * 60_000);
}

async function scheduleRegular(now: Date, delayMs: number): Promise<void> {
  const at = new Date(now.getTime() + delayMs);
  await browser.alarms.create(ALARMS.regular, { when: at.getTime() });
  await updateLocal('scheduler', (s) => ({ ...s, nextRegularAt: at.toISOString() }));
}

/** 保证闹钟都在（Service Worker 启动、安装、升级、远程配置变化时调用） */
export async function ensureAlarms(now: Date = new Date()): Promise<void> {
  const cfg = await refreshRemoteConfig(now);
  const s = await getLocal('scheduler');
  const regular = await browser.alarms.get(ALARMS.regular);
  if (!regular) {
    // 已经过了应同步的时间（或从没同步过）：1 分钟后补一次；否则按原计划
    const due = !s.nextRegularAt || new Date(s.nextRegularAt).getTime() <= now.getTime();
    await scheduleRegular(now, due ? CATCH_UP_MS : new Date(s.nextRegularAt ?? now).getTime() - now.getTime());
  }
  const promo = await browser.alarms.get(ALARMS.promo);
  if (!promo || promo.periodInMinutes !== cfg.intervals.promoMinutes) await browser.alarms.create(ALARMS.promo, { periodInMinutes: cfg.intervals.promoMinutes, delayInMinutes: cfg.intervals.promoMinutes });
  const rt = await browser.alarms.get(ALARMS.realtime);
  if (!rt || rt.periodInMinutes !== cfg.intervals.realtimeMinutes) await browser.alarms.create(ALARMS.realtime, { periodInMinutes: cfg.intervals.realtimeMinutes, delayInMinutes: 1 });
  await ensureTick();
}

const expiredLogins = (s: SchedulerState): string[] => Object.entries(s.platformLogins).flatMap(([k, v]) => (v.state === 'EXPIRED' ? [k] : []));

/** 有未结束的任务、回填没做完、或平台后台登录过期（要尽快发现恢复）时，保持每分钟一次的 tick，否则删掉 */
export async function ensureTick(): Promise<void> {
  const s = await getLocal('scheduler');
  const needed = (await listJobs(isOpen)).length > 0 || s.backfillNextAt !== null || expiredLogins(s).length > 0;
  const has = await browser.alarms.get(ALARMS.tick);
  if (needed && !has) await browser.alarms.create(ALARMS.tick, { periodInMinutes: 1 });
  if (!needed && has) await browser.alarms.clear(ALARMS.tick);
}

/** 推进任务、回填，刷新角标 */
export async function runAndRefresh(clock: Clock = realClock): Promise<void> {
  await pump(clock);
  if (await continueBackfill(clock.now())) await pump(clock);
  await refreshBadge();
  await ensureTick();
}

/** 角标汇总所有平台：任一平台有提醒显示「!」 */
export async function refreshBadge(): Promise<void> {
  const s = await getLocal('scheduler');
  const loggedIn = (await getLocal('auth')) !== null;
  const bindings = await getLocal('bindings');
  const views = [];
  for (const a of adapters()) {
    const store = loggedIn ? await a.detectStore().catch(() => null) : null;
    const binding = store ? bindings.find((b) => b.platform === a.platform && b.platformStoreId === store.platformStoreId) : undefined;
    views.push(await buildStatus(a, binding?.storeId ?? null, s));
  }
  // 角标只是提示，失败不影响同步
  await applyBadge(mergeBadges(views)).catch(() => undefined);
}

/**
 * 登录过期期间每分钟看一次是否已恢复（按平台和登录范围）；这个平台已经没有绑定的店了，就不再提醒它的登录
 */
async function recheckExpiredLogins(now: Date): Promise<void> {
  const s = await getLocal('scheduler');
  const bindings = await getLocal('bindings');
  for (const key of expiredLogins(s)) {
    const [platform = '', scope = ''] = key.split('/');
    const a = isPlatform(platform) ? getAdapter(platform) : null;
    if (!a || !bindings.some((b) => b.platform === platform)) {
      await updateLocal('scheduler', (v) => {
        const { [key]: _gone, ...rest } = v.platformLogins;
        return { ...v, platformLogins: rest };
      });
      continue;
    }
    await recordLogin(a, scope, await a.checkLogin(scope).catch(() => ({ state: 'EXPIRED' as const, loginUrl: a.loginUrl })), now);
  }
}

export async function onAlarm(name: string, now: Date = new Date(), clock: Clock = realClock): Promise<void> {
  const before = expiredLogins(await getLocal('scheduler'));
  switch (name) {
    case ALARMS.regular: {
      // 先安排下一次，保证这次出错也不会停掉日常同步
      await scheduleRegular(now, await nextRegularDelayMs());
      await refreshBindings().catch(() => undefined);
      // 每个平台各自发起一轮（009）
      for (const { platform, result: r } of await startRounds({ purpose: 'REGULAR', now })) log('info', { event: 'alarm.regular', platform, state: r.kind, code: r.kind === 'SKIPPED' ? r.reason : null });
      break;
    }
    case ALARMS.promo: {
      for (const { platform, result: r } of await startRounds({ purpose: 'PROMO_HOURLY', now })) log('info', { event: 'alarm.promo', platform, state: r.kind, code: r.kind === 'SKIPPED' ? r.reason : null });
      break;
    }
    case ALARMS.realtime:
      await syncRealtimePromo(now);
      break;
    case ALARMS.tick:
      await recheckExpiredLogins(now);
      await cleanupFinished(now);
      await purgeExpiredTemp(now.getTime()).catch(() => 0);
      break;
    default:
      return;
  }
  // 某个平台的登录从过期恢复：5 分钟内补一次日常同步（US4-3）
  const after = (await getLocal('scheduler')).platformLogins;
  if (before.some((k) => after[k]?.state === 'OK')) await scheduleRegular(now, CATCH_UP_MS);
  await runAndRefresh(clock);
}
