import { getLocal, updateLocal } from '../storage/local';
import { deleteTemp, getTemp, putTemp } from '../storage/temp-files';
import { loginKey, type JobPurpose, type StoreBinding } from '../storage/types';
import { adapters, AdapterError, getAdapter, primaryScope, scopeInfo, scopeOf, type Platform, type PlatformAdapter, type ReportTarget, type SyncStep, type TargetInfo } from './adapter';
import { api, ApiError, NotLoggedInError } from './api-client';
import { report, reportRound, type CollectCode, type RoundOutcome } from './errors-report';
import { ACTIVE_STATES, createJob, getJob, isRunnable, listJobs, MAX_ATTEMPTS, patchJob, transition, type StoredJob } from './jobs';
import { acquireStoreLock, releaseStoreLock } from './locks';
import { log } from './log';
import { isKindPaused, pauseKind, pauseStore } from './pauses';
import { currentConfig, isKindDisabled, isUploadBlocked, refreshRemoteConfig } from './remote-config';
import { stripReport, StripSelfCheckError } from './strip';
import { beijingToday, halve, planRound, type PlannedJob } from './sync-plan';
import { pluginVersion } from './version';

/**
 * 同步引擎（002 T024、research R7、R8）：一轮同步 = 每类报表一个或几个任务（SyncJob），由 pump() 逐步推进。
 * 多平台（009 research R7）：每个平台各自发起一轮（一轮只属于一家店）；任务记下平台，按平台取适配器。
 *
 * 防串店（research R8）：发起导出前、下载完成后、上传前三次核对当前登录的店铺，不一致就中止并丢弃文件；
 * 上传时带上平台店铺 ID，服务端再核对一次。
 * 脱敏（research R4、R5）：原始字节只在内存中；脱敏和自检通过后才写入 IndexedDB 暂存，然后上传。
 */
export const EXPORT_POLL_MS = 10_000;
export const SERVER_POLL_MS = 5_000;
/** 超过 10 分钟仍未生成记为 EXPORT_TIMEOUT（US2-4） */
export const EXPORT_TIMEOUT_MS = 10 * 60_000;
/** 服务端超过 30 分钟没有给出结果：记为失败，稍后重试查询 */
export const SERVER_TIMEOUT_MS = 30 * 60_000;
/** 单个上传文件的上限（spec 边界情况：不超过 50 MB，留出余量） */
export const MAX_UPLOAD_BYTES = 45 * 1024 * 1024;

const MIME = { csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as const;

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}
export const realClock: Clock = { now: () => new Date(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

const targetOf = (j: StoredJob): ReportTarget => ({ kind: j.kind, ...(j.subKind ? { subKind: j.subKind } : {}) });
const infoOf = (a: PlatformAdapter, j: StoredJob): TargetInfo | undefined => a.targets().find((t) => t.target.kind === j.kind && (t.target.subKind ?? '') === (j.subKind ?? ''));

/** 记下某个登录范围的检查结果（面板提醒、登录恢复后补同步都看它） */
export async function recordLogin(a: PlatformAdapter, scope: string, login: { state: 'OK' } | { state: 'EXPIRED'; loginUrl: string }, now: Date): Promise<void> {
  const key = loginKey(a.platform, scope);
  await updateLocal('scheduler', (s) => ({ ...s, platformLogins: { ...s.platformLogins, [key]: { state: login.state, loginUrl: login.state === 'EXPIRED' ? login.loginUrl : null, checkedAt: now.toISOString() } } }));
}

/** 回填进度等需要在任务结束时更新的地方（US5，由 backfill.ts 注册） */
type JobHook = (j: StoredJob) => Promise<void>;
const finishHooks: JobHook[] = [];
export function onJobFinished(f: JobHook): void {
  finishHooks.push(f);
}

// ---------------------------------------------------------------------------
// 发起一轮
// ---------------------------------------------------------------------------

export type RoundStart =
  | { kind: 'STARTED'; roundId: string; jobs: number }
  | { kind: 'MERGED'; roundId: string }
  /** 回填或推广同步正在进行：等它结束后自动开始这一轮 */
  | { kind: 'QUEUED'; afterRoundId: string }
  | { kind: 'SKIPPED'; reason: 'NO_ADAPTER' | 'NOT_LOGGED_IN' | 'READ_ONLY' | 'UPGRADE_REQUIRED' | 'PLATFORM_LOGIN_EXPIRED' | 'NO_STORE' | 'NOT_BOUND' | 'STORE_PAUSED' | 'NOTHING_TO_SYNC' };

export interface RoundOptions {
  platform: Platform;
  purpose: Exclude<JobPurpose, 'BACKFILL'>;
  /** 只同步这些类别（targetKey）；不传为全部 */
  only?: readonly string[];
  now?: Date;
}

/** 检查能不能同步这个平台当前登录的店铺；可以时返回适配器和绑定 */
export async function precheck(platform: Platform, now: Date = new Date()): Promise<{ ok: true; adapter: PlatformAdapter; binding: StoreBinding } | { ok: false; reason: Extract<RoundStart, { kind: 'SKIPPED' }>['reason'] }> {
  const adapter = getAdapter(platform);
  if (!adapter) return { ok: false, reason: 'NO_ADAPTER' };
  if (!(await getLocal('auth'))) return { ok: false, reason: 'NOT_LOGGED_IN' };
  const sched = await getLocal('scheduler');
  if (sched.readOnlyMember) return { ok: false, reason: 'READ_ONLY' };
  const cfg = await refreshRemoteConfig(now);
  if (isUploadBlocked(cfg)) return { ok: false, reason: 'UPGRADE_REQUIRED' };
  // 这个平台还没有绑定任何店铺：不检查登录（卖家可能不用这个平台，不提醒它的登录过期）
  const bindings = (await getLocal('bindings')).filter((b) => b.platform === platform);
  if (bindings.length === 0) return { ok: false, reason: 'NOT_BOUND' };
  const login = await adapter.checkLogin();
  await recordLogin(adapter, primaryScope(adapter), login, now);
  if (login.state === 'EXPIRED') return { ok: false, reason: 'PLATFORM_LOGIN_EXPIRED' };
  const store = await adapter.detectStore();
  if (!store) return { ok: false, reason: 'NO_STORE' };
  const binding = bindings.find((b) => b.platformStoreId === store.platformStoreId);
  if (!binding || !binding.syncEnabled) return { ok: false, reason: 'NOT_BOUND' };
  if (sched.pausedStores[binding.storeId]) return { ok: false, reason: 'STORE_PAUSED' };
  return { ok: true, adapter, binding };
}

/** 每个已注册的平台各自发起一轮（日常、推广、手动同步全部平台时用） */
export async function startRounds(opts: Omit<RoundOptions, 'platform'>): Promise<Array<{ platform: Platform; result: RoundStart }>> {
  const out: Array<{ platform: Platform; result: RoundStart }> = [];
  for (const a of adapters()) out.push({ platform: a.platform, result: await startRound({ ...opts, platform: a.platform }) });
  return out;
}

export async function startRound(opts: RoundOptions): Promise<RoundStart> {
  const now = opts.now ?? new Date();
  const pre = await precheck(opts.platform, now);
  if (!pre.ok) return { kind: 'SKIPPED', reason: pre.reason };
  const { adapter, binding } = pre;
  const roundId = `${binding.storeId}:${now.getTime().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  const holder = await acquireStoreLock(binding.storeId, roundId, opts.purpose, now);
  if (holder) {
    // 日常或手动同步进行中：合并成一轮（US3-3）。回填、推广同步进行中：排在它后面（手动优先于日常）
    if (holder.purpose === 'REGULAR' || holder.purpose === 'MANUAL' || opts.purpose === 'PROMO_HOURLY') return { kind: 'MERGED', roundId: holder.roundId };
    const purpose = opts.purpose;
    await updateLocal('scheduler', (s) => ({
      ...s,
      pendingRounds: { ...s.pendingRounds, [binding.storeId]: s.pendingRounds[binding.storeId]?.purpose === 'MANUAL' ? { platform: adapter.platform, purpose: 'MANUAL' } : { platform: adapter.platform, purpose } },
    }));
    return { kind: 'QUEUED', afterRoundId: holder.roundId };
  }

  const cfg = await currentConfig();
  const planned: PlannedJob[] = [];
  // 主登录范围以外的范围（例如阿里妈妈）：每个范围查一次登录，过期的只跳过用到它的类别（009 research R8）
  const scopeOk = new Map<string, boolean>([[primaryScope(adapter), true]]);
  let skippedForLogin = false;
  for (const p of planRound(opts.purpose, adapter.targets(), beijingToday(now))) {
    const key = p.info.target.subKind ? `${p.info.target.kind}:${p.info.target.subKind}` : p.info.target.kind;
    if (opts.only && !opts.only.includes(key)) continue;
    if (isKindDisabled(cfg, adapter.platform, p.info.target.kind, p.info.target.subKind)) continue;
    if (await isKindPaused(adapter.platform, binding.storeId, p.info.target.kind, p.info.target.subKind)) continue;
    const scope = scopeOf(adapter, p.info);
    if (!scopeOk.has(scope)) {
      const login = await adapter.checkLogin(scope);
      await recordLogin(adapter, scope, login, now);
      scopeOk.set(scope, login.state === 'OK');
    }
    if (!scopeOk.get(scope)) {
      skippedForLogin = true;
      continue;
    }
    planned.push(p);
  }
  if (planned.length === 0) {
    await releaseStoreLock(binding.storeId, roundId);
    return { kind: 'SKIPPED', reason: skippedForLogin ? 'PLATFORM_LOGIN_EXPIRED' : 'NOTHING_TO_SYNC' };
  }
  for (const p of planned) {
    await createJob(
      {
        roundId,
        platform: adapter.platform,
        storeId: binding.storeId,
        platformStoreId: binding.platformStoreId,
        kind: p.info.target.kind,
        ...(p.info.target.subKind ? { subKind: p.info.target.subKind } : {}),
        purpose: opts.purpose,
        rangeFrom: p.rangeFrom,
        rangeTo: p.rangeTo,
        transport: p.info.transport,
      },
      now,
    );
  }
  log('info', { event: 'round.started', storeId: binding.storeId, platform: adapter.platform, state: opts.purpose, rowCount: planned.length });
  return { kind: 'STARTED', roundId, jobs: planned.length };
}

// ---------------------------------------------------------------------------
// 推进任务
// ---------------------------------------------------------------------------

async function discardTemp(j: StoredJob): Promise<void> {
  if (j.tempFileId) await deleteTemp(j.tempFileId).catch(() => undefined);
}

/** 当前登录的店铺是否仍是任务创建时的那家（research R8） */
async function sameStore(a: PlatformAdapter, j: StoredJob): Promise<boolean> {
  const s = await a.detectStore();
  return s?.platformStoreId === j.platformStoreId;
}

async function abortStoreChanged(j: StoredJob, now: Date): Promise<void> {
  await discardTemp(j);
  await transition(j.jobId, 'ABORTED_STORE_CHANGED', { errorCode: 'STORE_MISMATCH' }, now);
  log('warn', { event: 'job.aborted-store-changed', storeId: j.storeId, kind: j.kind });
}

async function reportError(a: PlatformAdapter, j: StoredJob, step: SyncStep, code: CollectCode, pageMarker: string): Promise<void> {
  await report({ platform: j.platform, storeId: j.storeId, kind: j.kind, step, code, pageMarker }, a.adapterVersion);
}

async function handleAdapterError(a: PlatformAdapter, j: StoredJob, e: AdapterError, now: Date): Promise<void> {
  await reportError(a, j, e.step, e.code, e.pageMarker);
  log('warn', { event: 'job.adapter-error', storeId: j.storeId, kind: j.kind, code: e.code, state: j.state });
  switch (e.code) {
    case 'LOGIN_EXPIRED': {
      await transition(j.jobId, 'SKIPPED_LOGIN', { errorCode: e.code }, now);
      const scope = scopeOf(a, infoOf(a, j));
      await recordLogin(a, scope, { state: 'EXPIRED', loginUrl: scopeInfo(a, scope).loginUrl }, now);
      return;
    }
    case 'ENTRY_CHANGED':
    case 'RISK_CONTROL':
      // 疑似平台改版：暂停这一类，等插件更新或卖家点「重试」。
      // 平台要求安全验证（009 research R9）：插件不自动处理，暂停这一类，卖家在后台手动验证后点「重试」
      await discardTemp(j);
      await pauseKind(j.platform, j.storeId, j.kind, j.subKind, e.code, now);
      await transition(j.jobId, 'PAUSED_FORMAT', { errorCode: e.code }, now);
      return;
    case 'TRANSPORT_REJECTED': {
      const info = infoOf(a, j);
      if (j.transport === 'BACKGROUND' && info?.allowPageFallback) {
        // 改用页面请求，从头再来一次
        await transition(j.jobId, 'QUEUED', { transport: 'PAGE', errorCode: e.code }, now);
        return;
      }
      await transition(j.jobId, 'FAILED', { errorCode: e.code }, now);
      return;
    }
    default:
      await transition(j.jobId, 'FAILED', { errorCode: e.code }, now);
  }
}

/** 文件过大：日期范围对半拆成两个子任务重新导出；只剩 1 天仍过大时失败并上报 */
async function splitOrGiveUp(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  await discardTemp(j);
  const halves = halve(j.rangeFrom, j.rangeTo);
  if (!halves) {
    await reportError(a, j, 'STRIPPING', 'FILE_TOO_LARGE', 'local:file-size');
    await transition(j.jobId, 'FAILED', { errorCode: 'FILE_TOO_LARGE', attempts: MAX_ATTEMPTS - 1 }, now);
    return;
  }
  for (const [rangeFrom, rangeTo] of halves) {
    await createJob({ roundId: j.roundId, platform: j.platform, storeId: j.storeId, platformStoreId: j.platformStoreId, kind: j.kind, ...(j.subKind ? { subKind: j.subKind } : {}), purpose: j.purpose, rangeFrom, rangeTo, transport: j.transport }, now);
  }
  await transition(j.jobId, 'SPLIT', { errorCode: 'FILE_TOO_LARGE' }, now);
}

async function stepQueued(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  // 按这一类用到的登录范围检查（例如淘宝推广看阿里妈妈的登录）
  const scope = scopeOf(a, infoOf(a, j));
  const login = await a.checkLogin(scope);
  if (login.state === 'EXPIRED') {
    await transition(j.jobId, 'SKIPPED_LOGIN', { errorCode: 'LOGIN_EXPIRED' }, now);
    await recordLogin(a, scope, login, now);
    return;
  }
  if (!(await sameStore(a, j))) return abortStoreChanged(j, now);
  await transition(j.jobId, 'EXPORT_REQUESTED', { exportRequestedAt: now.toISOString() }, now);
  const { ref } = await a.requestExport(targetOf(j), j.rangeFrom, j.rangeTo, j.transport);
  await transition(j.jobId, 'WAITING_EXPORT', { exportTaskRef: ref, nextAttemptAt: new Date(now.getTime() + EXPORT_POLL_MS).toISOString() }, now);
}

async function stepWaitingExport(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  if (!j.exportTaskRef) return void (await transition(j.jobId, 'QUEUED', {}, now));
  const r = await a.pollExport(targetOf(j), j.exportTaskRef, j.transport);
  if (r.state === 'READY') return void (await transition(j.jobId, 'DOWNLOADING', { downloadRef: r.downloadRef }, now));
  if (r.state === 'FAILED') return void (await transition(j.jobId, 'FAILED', { errorCode: 'EXPORT_FAILED', resumeFrom: 'QUEUED' }, now));
  const started = new Date(j.exportRequestedAt ?? j.updatedAt).getTime();
  if (now.getTime() - started > EXPORT_TIMEOUT_MS) {
    await reportError(a, j, 'WAITING_EXPORT', 'EXPORT_TIMEOUT', 'local:export-timeout');
    return void (await transition(j.jobId, 'FAILED', { errorCode: 'EXPORT_TIMEOUT', resumeFrom: 'QUEUED' }, now));
  }
  await patchJob(j.jobId, { nextAttemptAt: new Date(now.getTime() + EXPORT_POLL_MS).toISOString() }, now);
}

/** 下载 → 核对店铺 → 脱敏与自检 → 暂存；原始字节只在这个函数的内存里 */
async function stepDownloading(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  if (!j.downloadRef) return void (await transition(j.jobId, 'QUEUED', {}, now));
  const file = await a.download(targetOf(j), j.downloadRef, j.transport);
  if (!(await sameStore(a, j))) return abortStoreChanged(j, now);
  await transition(j.jobId, 'STRIPPING', {}, now);
  let stripped;
  try {
    stripped = stripReport(file.bytes, file.format, a.stripRule(targetOf(j)));
  } catch (e) {
    if (!(e instanceof StripSelfCheckError)) throw e;
    // FR-012：无法确认脱敏完成，不上传，暂停这一类并上报（上报内容只有错误码）
    await reportError(a, j, 'STRIPPING', 'SELF_CHECK_FAILED', `local:strip:${e.reason}`);
    await pauseKind(j.platform, j.storeId, j.kind, j.subKind, `SELF_CHECK_FAILED:${e.reason}`, now);
    await transition(j.jobId, 'PAUSED_FORMAT', { errorCode: 'SELF_CHECK_FAILED' }, now);
    return;
  }
  if (stripped.bytes.byteLength > MAX_UPLOAD_BYTES) return splitOrGiveUp(a, j, now);
  const tempFileId = `${j.jobId}:${now.getTime()}`;
  await putTemp({ id: tempFileId, jobId: j.jobId, bytes: stripped.bytes, format: stripped.format, createdAt: now.getTime() });
  await transition(j.jobId, 'UPLOADING', { tempFileId, result: { status: 'STRIPPED', rowCount: stripped.rowCount, sellerMessage: null } }, now);
}

async function stepUploading(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  const temp = j.tempFileId ? await getTemp(j.tempFileId) : undefined;
  // 暂存的文件没了（超过 24 小时被清理）：重新导出
  if (!temp) return void (await transition(j.jobId, 'QUEUED', { tempFileId: undefined }, now));
  if (isUploadBlocked(await currentConfig())) return void (await transition(j.jobId, 'FAILED', { errorCode: 'UPGRADE_REQUIRED' }, now));
  if (!(await sameStore(a, j))) return abortStoreChanged(j, now);
  const name = `${j.kind}${j.subKind ? `-${j.subKind}` : ''}-${j.rangeFrom}-${j.rangeTo}.${temp.format}`;
  try {
    const r = await api.upload(
      {
        platform: j.platform,
        storeId: j.storeId,
        kind: j.kind,
        ...(j.subKind ? { subKind: j.subKind } : {}),
        rangeFrom: j.rangeFrom,
        rangeTo: j.rangeTo,
        downloadedAt: new Date(temp.createdAt).toISOString(),
        platformStoreId: j.platformStoreId,
        pluginVersion: pluginVersion(),
      },
      { bytes: temp.bytes, name, type: MIME[temp.format] },
    );
    if (r.status === 'DUPLICATE') return finishDone(j, { status: 'DUPLICATE', rowCount: j.result?.rowCount ?? null, sellerMessage: null }, now);
    await transition(j.jobId, 'WAITING_SERVER', { batchId: r.batchId, nextAttemptAt: new Date(now.getTime() + SERVER_POLL_MS).toISOString() }, now);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    await handleUploadError(a, j, e, now);
  }
}

async function handleUploadError(a: PlatformAdapter, j: StoredJob, e: ApiError, now: Date): Promise<void> {
  if (e instanceof NotLoggedInError) return void (await transition(j.jobId, 'FAILED', { errorCode: 'NOT_LOGGED_IN' }, now));
  if (e.code === 'STORE_BINDING_MISMATCH' || e.code === 'SYNC_PAUSED' || e.code === 'NOT_FOUND') {
    // 服务端认为这家店的绑定不对：暂停这家店，等刷新绑定关系后再同步
    await reportError(a, j, 'UPLOADING', 'STORE_BINDING_MISMATCH', '/api/ingest/uploads');
    await pauseStore(j.storeId, e.code, now);
    await discardTemp(j);
    return void (await transition(j.jobId, 'REJECTED', { errorCode: e.code }, now));
  }
  if (e.code === 'FORBIDDEN_ROLE') {
    await updateLocal('scheduler', (s) => ({ ...s, readOnlyMember: true }));
    await discardTemp(j);
    return void (await transition(j.jobId, 'REJECTED', { errorCode: e.code }, now));
  }
  if (e.code === 'FILE_TOO_LARGE') return splitOrGiveUp(a, j, now);
  if (e.code === 'QUOTA_EXCEEDED') {
    const sec = typeof e.extra['retryAfterSec'] === 'number' ? e.extra['retryAfterSec'] : 3600;
    return void (await transition(j.jobId, 'FAILED', { errorCode: e.code, nextAttemptAt: new Date(now.getTime() + sec * 1000).toISOString() }, now));
  }
  await transition(j.jobId, 'FAILED', { errorCode: e.status >= 500 || e.status === 0 ? 'SERVER_ERROR' : e.code }, now);
}

async function finishDone(j: StoredJob, result: NonNullable<StoredJob['result']>, now: Date): Promise<void> {
  await discardTemp(j);
  await transition(j.jobId, 'DONE', { result, tempFileId: undefined }, now);
}

const SERVER_PENDING = new Set(['RECEIVED', 'SCANNING', 'PARSING']);

async function stepWaitingServer(a: PlatformAdapter, j: StoredJob, now: Date): Promise<void> {
  if (!j.batchId) return void (await transition(j.jobId, 'QUEUED', {}, now));
  const b = await api.batch(j.batchId);
  const result = { status: b.status, rowCount: b.rowCount, sellerMessage: b.sellerMessage };
  if (SERVER_PENDING.has(b.status)) {
    if (now.getTime() - new Date(j.updatedAt).getTime() > SERVER_TIMEOUT_MS) return void (await transition(j.jobId, 'FAILED', { errorCode: 'SERVER_ERROR', resumeFrom: 'WAITING_SERVER' }, now));
    return void (await patchJob(j.jobId, { nextAttemptAt: new Date(now.getTime() + SERVER_POLL_MS).toISOString() }, now));
  }
  switch (b.status) {
    case 'SUCCEEDED':
    case 'PARTIAL':
    case 'DUPLICATE':
    case 'FORMAT_MISMATCH':
      // FORMAT_MISMATCH 在服务端视角已处理完，面板显示服务端的提示
      return finishDone(j, result, now);
    case 'REJECTED_PII':
      // US2-5：服务端检出个人信息 → 暂停这一类，提示更新插件，并上报
      await reportError(a, j, 'WAITING_SERVER', 'PII_DETECTED', '/api/ingest/batches/:id');
      await pauseKind(j.platform, j.storeId, j.kind, j.subKind, 'PII_DETECTED', now);
      await discardTemp(j);
      return void (await transition(j.jobId, 'REJECTED', { errorCode: 'PII_DETECTED', result }, now));
    case 'REJECTED_STORE_MISMATCH':
      await reportError(a, j, 'WAITING_SERVER', 'STORE_MISMATCH', '/api/ingest/batches/:id');
      await pauseStore(j.storeId, 'STORE_MISMATCH', now);
      await discardTemp(j);
      return void (await transition(j.jobId, 'REJECTED', { errorCode: 'STORE_MISMATCH', result }, now));
    case 'UNREADABLE':
      await reportError(a, j, 'WAITING_SERVER', 'FORMAT_MISMATCH', '/api/ingest/batches/:id');
      await pauseKind(j.platform, j.storeId, j.kind, j.subKind, 'UNREADABLE', now);
      await discardTemp(j);
      return void (await transition(j.jobId, 'REJECTED', { errorCode: 'UNREADABLE', result }, now));
    case 'REJECTED_QUOTA':
      return void (await transition(j.jobId, 'FAILED', { errorCode: 'QUOTA_EXCEEDED', resumeFrom: 'UPLOADING', result }, now));
    default:
      // FAILED 等：服务端处理失败，稍后重新上传
      return void (await transition(j.jobId, 'FAILED', { errorCode: 'SERVER_ERROR', resumeFrom: 'UPLOADING', result }, now));
  }
}

/** 推进一个任务一步；任何异常都落到任务状态上，不向外抛 */
export async function step(jobId: string, now: Date = new Date()): Promise<void> {
  let j = await getJob(jobId);
  const a = j ? getAdapter(j.platform) : null;
  if (!a || !j) return;
  const before = j.state;
  try {
    if (j.state === 'FAILED') j = await transition(j.jobId, j.resumeFrom && j.resumeFrom !== 'EXPORT_REQUESTED' ? j.resumeFrom : 'QUEUED', {}, now);
    switch (j.state) {
      case 'QUEUED':
        await stepQueued(a, j, now);
        break;
      case 'EXPORT_REQUESTED':
        // 发起导出时被中断，不知道平台是否收到：重新发起
        await transition(j.jobId, 'QUEUED', {}, now);
        break;
      case 'WAITING_EXPORT':
        await stepWaitingExport(a, j, now);
        break;
      case 'DOWNLOADING':
        await stepDownloading(a, j, now);
        break;
      case 'STRIPPING':
        // 脱敏时被中断：内存中的文件已经没了，重新下载
        await transition(j.jobId, 'DOWNLOADING', {}, now);
        break;
      case 'UPLOADING':
        await stepUploading(a, j, now);
        break;
      case 'WAITING_SERVER':
        await stepWaitingServer(a, j, now);
        break;
      default:
        break;
    }
  } catch (e) {
    const cur = (await getJob(jobId)) ?? j;
    if (e instanceof AdapterError) await handleAdapterError(a, cur, e, now);
    else if (e instanceof ApiError) await transition(cur.jobId, 'FAILED', { errorCode: e instanceof NotLoggedInError ? 'NOT_LOGGED_IN' : 'SERVER_ERROR' }, now);
    else {
      log('error', { event: 'job.unexpected', storeId: cur.storeId, kind: cur.kind, state: cur.state, code: e instanceof Error ? e.name : 'unknown' });
      await transition(cur.jobId, 'FAILED', { errorCode: 'UNEXPECTED' }, now);
    }
  }
  const after = await getJob(jobId);
  // 离开了进行中的状态（包括重试后再次失败）：更新回填进度，并看这一轮是否结束
  if (after && !ACTIVE_STATES.includes(after.state) && (ACTIVE_STATES.includes(before) || before === 'FAILED')) {
    for (const h of finishHooks) await h(after).catch(() => undefined);
    await maybeFinishRound(after.roundId, now);
  }
}

// ---------------------------------------------------------------------------
// 一轮结束
// ---------------------------------------------------------------------------

const OUTCOME: Partial<Record<StoredJob['state'], RoundOutcome>> = {
  DONE: 'DONE',
  FAILED: 'FAILED',
  SKIPPED_LOGIN: 'SKIPPED_LOGIN',
  PAUSED_FORMAT: 'PAUSED_FORMAT',
  REJECTED: 'REJECTED',
  ABORTED_STORE_CHANGED: 'ABORTED_STORE_CHANGED',
};
const CODES = new Set<string>(['LOGIN_EXPIRED', 'RATE_LIMITED', 'EXPORT_TIMEOUT', 'ENTRY_CHANGED', 'TRANSPORT_REJECTED', 'NETWORK', 'FILE_TOO_LARGE', 'SELF_CHECK_FAILED', 'PII_DETECTED', 'STORE_MISMATCH', 'STORE_BINDING_MISMATCH', 'QUOTA_EXCEEDED', 'FORMAT_MISMATCH', 'SERVER_ERROR', 'RISK_CONTROL']);

/**
 * 一轮中没有进行中的任务、也没有等待重试的任务时：上报这一轮的结果（C1，服务端按 roundId 幂等覆盖），释放店铺锁。
 * 已经放弃重试的 FAILED 记为 FAILED。
 */
export async function maybeFinishRound(roundId: string, now: Date = new Date()): Promise<boolean> {
  const jobs = await listJobs((x) => x.roundId === roundId);
  if (jobs.length === 0) return false;
  const open = jobs.some((x) => ACTIVE_STATES.includes(x.state) || (x.state === 'FAILED' && x.attempts < MAX_ATTEMPTS));
  if (open) return false;
  const first = jobs[0] as StoredJob;
  const items = jobs
    .filter((x) => x.state !== 'SPLIT')
    .map((x) => ({
      kind: x.kind,
      ...(x.subKind ? { subKind: x.subKind } : {}),
      outcome: OUTCOME[x.state] ?? 'FAILED',
      ...(x.errorCode && CODES.has(x.errorCode) ? { code: x.errorCode as CollectCode } : {}),
    }));
  await reportRound({ storeId: first.storeId, roundId, purpose: first.purpose, startedAt: first.createdAt, finishedAt: now.toISOString(), items });
  await releaseStoreLock(first.storeId, roundId);
  if (first.purpose === 'REGULAR' || first.purpose === 'MANUAL') await updateLocal('scheduler', (s) => ({ ...s, lastRegularAt: now.toISOString() }));
  log('info', { event: 'round.finished', storeId: first.storeId, rowCount: items.length });
  // 排队等着的一轮（例如回填期间点了「立即同步」）现在开始
  const pending = (await getLocal('scheduler')).pendingRounds[first.storeId];
  if (pending) {
    await updateLocal('scheduler', (s) => {
      const { [first.storeId]: _done, ...rest } = s.pendingRounds;
      return { ...s, pendingRounds: rest };
    });
    await startRound({ platform: pending.platform, purpose: pending.purpose, now });
  }
  return true;
}

/**
 * 把能推进的任务推进到底：没有到时间的任务时，等到最近的一个到时间（最多等 maxIdleMs）；全部结束或停住时返回。
 * 同一时刻只有一个 pump 在跑（Service Worker 内）。
 */
let pumping: Promise<void> | null = null;
export function pump(clock: Clock = realClock, maxIdleMs = 30_000): Promise<void> {
  if (pumping) return pumping;
  pumping = (async () => {
    try {
      for (;;) {
        const now = clock.now();
        const due = await listJobs((j) => isRunnable(j, now));
        if (due.length > 0) {
          for (const j of due) await step(j.jobId, clock.now());
          continue;
        }
        const waiting = await listJobs((j) => ACTIVE_STATES.includes(j.state) || (j.state === 'FAILED' && j.attempts < MAX_ATTEMPTS));
        if (waiting.length === 0) return;
        const next = Math.min(...waiting.map((j) => new Date(j.nextAttemptAt).getTime())) - now.getTime();
        // 下一步要等很久（例如失败后的重试）：交给定时闹钟（scheduler 的 tick）
        if (next > maxIdleMs) return;
        await clock.sleep(Math.max(next, 200));
      }
    } finally {
      pumping = null;
    }
  })();
  return pumping;
}
