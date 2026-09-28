import { getLocal, updateLocal } from '../storage/local';
import type { BackfillProgress, StoreBinding } from '../storage/types';
import { adapters, targetKey, type PlatformAdapter } from './adapter';
import { createJob, getJob, gaveUp, jobIdOf, listJobs, ACTIVE_STATES, type StoredJob } from './jobs';
import { acquireStoreLock, releaseStoreLock } from './locks';
import { log } from './log';
import { isKindPaused } from './pauses';
import { currentConfig, isKindDisabled } from './remote-config';
import { onJobFinished, precheck } from './sync-runner';
import { addDays, BACKFILL_DAYS, BACKFILL_ORDER, beijingToday, splitRange } from './sync-plan';

/**
 * 首次绑定后回填历史数据（002 T035、FR-018、research R13）：
 * - 每类报表回填最近 90 天，按单次导出的最大天数切段，从近到远；类别按订单 → 资金明细 → 推广 → 商品
 * - 每次只跑一段（一轮只有一个任务），段与段之间随机间隔 20–60 秒；和日常同步用同一把店铺锁，不会同时进行
 * - 完成的日期段记在 BackfillProgress.doneRanges，浏览器重启后从断点继续，已完成的不重复上传
 */
export const GAP_MIN_MS = 20_000;
export const GAP_MAX_MS = 60_000;

/** 绑定或转移成功后调用：为每类报表建立回填进度（已有的不覆盖） */
export async function startBackfill(binding: StoreBinding, adapter: PlatformAdapter, now: Date = new Date()): Promise<void> {
  const today = beijingToday(now);
  const targetFrom = addDays(today, -(BACKFILL_DAYS - 1));
  await updateLocal('backfill', (list) => {
    const next = [...list];
    for (const t of adapter.targets()) {
      const exists = next.some((b) => b.storeId === binding.storeId && targetKey(b) === targetKey(t.target));
      if (!exists) next.push({ storeId: binding.storeId, kind: t.target.kind, ...(t.target.subKind ? { subKind: t.target.subKind } : {}), targetFrom, targetTo: today, doneRanges: [] });
    }
    return next;
  });
  await updateLocal('scheduler', (s) => ({ ...s, backfillNextAt: now.toISOString() }));
  log('info', { event: 'backfill.started', storeId: binding.storeId });
}

const covered = (b: BackfillProgress, [from, to]: [string, string]) => b.doneRanges.some(([f, t]) => f <= from && t >= to);

/** 这家店下一段要回填的：类别顺序优先，同一类从近到远；跳过已完成、正在进行、已放弃重试的段 */
async function nextSegment(storeId: string, adapter: PlatformAdapter): Promise<{ progress: BackfillProgress; range: [string, string]; maxRangeDays: number } | null> {
  const list = (await getLocal('backfill')).filter((b) => b.storeId === storeId);
  const cfg = await currentConfig();
  const order = (b: BackfillProgress) => BACKFILL_ORDER.indexOf(b.kind);
  for (const b of [...list].sort((x, y) => order(x) - order(y))) {
    const info = adapter.targets().find((t) => targetKey(t.target) === targetKey(b));
    if (!info) continue;
    if (isKindDisabled(cfg, adapter.platform, b.kind, b.subKind) || (await isKindPaused(adapter.platform, storeId, b.kind, b.subKind))) continue;
    for (const range of splitRange(b.targetFrom, b.targetTo, info.maxRangeDays)) {
      if (covered(b, range)) continue;
      const job = await getJob(jobIdOf({ storeId, kind: b.kind, ...(b.subKind ? { subKind: b.subKind } : {}), rangeFrom: range[0], rangeTo: range[1], purpose: 'BACKFILL' }));
      if (job && (ACTIVE_STATES.includes(job.state) || gaveUp(job) || job.state === 'FAILED')) continue;
      return { progress: b, range, maxRangeDays: info.maxRangeDays };
    }
  }
  return null;
}

/**
 * 到了时间且店铺空闲时，发起下一段回填；返回是否发起了。
 * 每个平台当前登录的那家店各发起一段（009：不同平台的店用各自的店铺锁，可以同时回填）。
 */
export async function continueBackfill(now: Date = new Date(), rand: () => number = Math.random): Promise<boolean> {
  const sched = await getLocal('scheduler');
  if (!sched.backfillNextAt || new Date(sched.backfillNextAt).getTime() > now.getTime()) return false;
  let started = false;
  const finished = new Set<string>();
  for (const a of adapters()) {
    const r = await backfillOne(a.platform, now);
    if (r === 'STARTED') started = true;
    else if (r !== null) finished.add(r.finished);
  }
  if (started) {
    const gap = GAP_MIN_MS + Math.floor(rand() * (GAP_MAX_MS - GAP_MIN_MS));
    await updateLocal('scheduler', (s) => ({ ...s, backfillNextAt: new Date(now.getTime() + gap).toISOString() }));
  } else if (finished.size > 0) {
    // 全部完成（或剩下的都放弃了重试）：停止回填，tick 可以停下
    const all = await getLocal('backfill');
    const pending = all.some((b) => !covered(b, [b.targetFrom, b.targetTo]) && !finished.has(b.storeId));
    if (!pending) await updateLocal('scheduler', (s) => ({ ...s, backfillNextAt: null }));
  }
  return started;
}

/** 这个平台当前登录的店：发起一段返回 STARTED；没有要回填的段返回 {finished: storeId}；其他情况（不能同步、店铺忙）返回 null */
async function backfillOne(platform: PlatformAdapter['platform'], now: Date): Promise<'STARTED' | { finished: string } | null> {
  const pre = await precheck(platform, now);
  if (!pre.ok) return null;
  const { adapter, binding } = pre;
  // 这家店还有进行中的任务（日常同步或上一段回填）：等它结束
  if ((await listJobs((j) => j.storeId === binding.storeId && ACTIVE_STATES.includes(j.state))).length > 0) return null;
  const seg = await nextSegment(binding.storeId, adapter);
  if (!seg) return { finished: binding.storeId };
  const roundId = `${binding.storeId}:bf:${now.getTime().toString(36)}`;
  if (await acquireStoreLock(binding.storeId, roundId, 'BACKFILL', now)) return null;
  const info = adapter.targets().find((t) => targetKey(t.target) === targetKey(seg.progress));
  const { created } = await createJob(
    {
      roundId,
      platform: adapter.platform,
      storeId: binding.storeId,
      platformStoreId: binding.platformStoreId,
      kind: seg.progress.kind,
      ...(seg.progress.subKind ? { subKind: seg.progress.subKind } : {}),
      purpose: 'BACKFILL',
      rangeFrom: seg.range[0],
      rangeTo: seg.range[1],
      transport: info?.transport ?? 'BACKGROUND',
    },
    now,
  );
  if (!created) {
    await releaseStoreLock(binding.storeId, roundId);
    return null;
  }
  return 'STARTED';
}

/** 回填的任务完成（含拆分出的子任务）：记入 doneRanges */
async function recordDone(j: StoredJob): Promise<void> {
  if (j.purpose !== 'BACKFILL' || j.state !== 'DONE') return;
  await updateLocal('backfill', (list) =>
    list.map((b) => (b.storeId === j.storeId && targetKey(b) === targetKey(j) ? { ...b, doneRanges: mergeRanges([...b.doneRanges, [j.rangeFrom, j.rangeTo]]) } : b)),
  );
}

/** 合并相邻或重叠的日期段 */
export function mergeRanges(ranges: Array<[string, string]>): Array<[string, string]> {
  const sorted = [...ranges].sort((a, b) => a[0].localeCompare(b[0]));
  const out: Array<[string, string]> = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && r[0] <= addDays(last[1], 1)) last[1] = r[1] > last[1] ? r[1] : last[1];
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** 这家店的回填是否已全部完成 */
export async function backfillDone(storeId: string): Promise<boolean> {
  const list = (await getLocal('backfill')).filter((b) => b.storeId === storeId);
  return list.length > 0 && list.every((b) => covered(b, [b.targetFrom, b.targetTo]));
}

onJobFinished(recordDone);
