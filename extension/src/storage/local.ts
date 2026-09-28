import { browser } from 'wxt/browser';
import type { AuthState, BackfillProgress, LoginCheck, SchedulerState, StoreBinding, StoreLockEntry, SyncJob } from './types';
import { EMPTY_SCHEDULER, loginKey } from './types';

/**
 * chrome.storage 的类型化封装（002 T007）。
 * - local：令牌、绑定缓存、任务表、调度状态、回填进度
 * - session：店铺锁（浏览器重启后自动清空）
 * 任务表按 jobId 存在一个键里：状态迁移「先写入再返回」（jobs.ts），Service Worker 被回收后从这里继续。
 */
interface LocalShape {
  auth: AuthState | null;
  bindings: StoreBinding[];
  jobs: Record<string, SyncJob>;
  scheduler: SchedulerState;
  backfill: BackfillProgress[];
}
interface SessionShape {
  locks: Record<string, StoreLockEntry>;
}

const LOCAL_DEFAULTS: LocalShape = { auth: null, bindings: [], jobs: {}, scheduler: EMPTY_SCHEDULER, backfill: [] };
const SESSION_DEFAULTS: SessionShape = { locks: {} };

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

type OldScheduler = SchedulerState & { platformLogin?: LoginCheck | null; pendingRound?: { storeId: string; purpose: 'MANUAL' | 'REGULAR' } | null };

/**
 * 旧版本（只采集拼多多）存下的数据升级到多平台（009）：
 * - 调度状态的 `platformLogin` 单值 → `platformLogins['PDD/default']`；`pendingRound` 单值 → `pendingRounds`
 * - 没有 platform 的任务、绑定 → 拼多多
 */
function upgrade<K extends keyof LocalShape>(key: K, v: LocalShape[K]): LocalShape[K] {
  if (key === 'scheduler') {
    const s = v as OldScheduler;
    if (!('platformLogin' in s) && !('pendingRound' in s)) return v;
    const { platformLogin, pendingRound, ...rest } = s;
    const platformLogins = platformLogin && Object.keys(rest.platformLogins).length === 0 ? { [loginKey('PDD', 'default')]: platformLogin } : rest.platformLogins;
    const pendingRounds = pendingRound && Object.keys(rest.pendingRounds).length === 0 ? { [pendingRound.storeId]: { platform: 'PDD' as const, purpose: pendingRound.purpose } } : rest.pendingRounds;
    return { ...rest, platformLogins, pendingRounds } as LocalShape[K];
  }
  if (key === 'jobs') {
    const jobs = v as Record<string, Partial<SyncJob>>;
    if (Object.values(jobs).every((j) => j.platform)) return v;
    return Object.fromEntries(Object.entries(jobs).map(([id, j]) => [id, { ...j, platform: j.platform ?? 'PDD' }])) as LocalShape[K];
  }
  if (key === 'bindings') return (v as Array<Partial<StoreBinding>>).map((b) => ({ ...b, platform: b.platform ?? 'PDD' })) as LocalShape[K];
  return v;
}

export async function getLocal<K extends keyof LocalShape>(key: K): Promise<LocalShape[K]> {
  const r = await browser.storage.local.get(key);
  const stored = r[key] as LocalShape[K] | undefined;
  const def = structuredClone(LOCAL_DEFAULTS[key]);
  if (stored === undefined || stored === null) return def;
  // 新版本给状态加了字段时，旧版本存下的对象缺这些字段：用默认值补齐（调度状态等）
  if (key !== 'jobs' && isPlainObject(def) && isPlainObject(stored)) return upgrade(key, { ...def, ...stored } as LocalShape[K]);
  return upgrade(key, stored);
}

export async function setLocal<K extends keyof LocalShape>(key: K, value: LocalShape[K]): Promise<void> {
  await browser.storage.local.set({ [key]: value });
}

export async function getSession<K extends keyof SessionShape>(key: K): Promise<SessionShape[K]> {
  const r = await browser.storage.session.get(key);
  return (r[key] as SessionShape[K] | undefined) ?? structuredClone(SESSION_DEFAULTS[key]);
}

/**
 * 同一个 Service Worker 内对同一个键的「读 → 改 → 写」串行执行，避免并发的两个迁移互相覆盖。
 * chrome.storage 没有事务；只有这一个 Service Worker 写这些键（弹出面板只发消息），进程内串行就够了。
 */
const chains = new Map<string, Promise<unknown>>();
export function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

export function updateLocal<K extends keyof LocalShape>(key: K, fn: (v: LocalShape[K]) => LocalShape[K] | Promise<LocalShape[K]>): Promise<LocalShape[K]> {
  return serialized(`local:${key}`, async () => {
    const v = await fn(await getLocal(key));
    await setLocal(key, v);
    return v;
  });
}

export function updateSession<K extends keyof SessionShape>(key: K, fn: (v: SessionShape[K]) => SessionShape[K]): Promise<SessionShape[K]> {
  return serialized(`session:${key}`, async () => {
    const v = fn(await getSession(key));
    await browser.storage.session.set({ [key]: v });
    return v;
  });
}
