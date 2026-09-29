import { getLocal } from '../storage/local';
import { adapters, getAdapter, type PlatformAdapter } from './adapter';
import { logout, openConnectPage } from './auth';
import { bind, bindingFor, refreshBindings, transfer } from './binding';
import { NotLoggedInError } from './api-client';
import { log } from './log';
import type { PlatformPanel, PopupRequest, PopupResponse, PopupState } from './messages';
import { clearKindPause, kindKey } from './pauses';
import { refreshBadge, runAndRefresh } from './scheduler';
import { buildStatus } from './status';
import { startRound } from './sync-runner';
import type { ReportKind } from './adapter';

/**
 * 处理弹出面板发来的请求（Service Worker 中运行）。面板只负责显示，所有动作都在这里完成。
 */
const BINDINGS_REFRESH_MS = 60_000;
let bindingsFetchedAt = 0;

/** 一个平台的面板：各平台各自识别店铺、各自找绑定（009 FR-009） */
async function panelOf(a: PlatformAdapter): Promise<PlatformPanel> {
  const login = await a.checkLogin().catch(() => null);
  const detected = login?.state === 'OK' ? await a.detectStore().catch(() => null) : null;
  const binding = detected ? await bindingFor(a.platform, detected.platformStoreId) : null;
  const hasBindings = (await getLocal('bindings')).some((b) => b.platform === a.platform);
  const storeLabel = (detected?.shopType && a.shopTypeLabels?.[detected.shopType]) || a.label;
  return { platform: a.platform, label: a.label, login, detected, storeLabel, binding, hasBindings, status: await buildStatus(a, binding?.storeId ?? null) };
}

export async function buildState(): Promise<PopupState> {
  const loggedIn = (await getLocal('auth')) !== null;
  const list = adapters();
  if (list.length === 0) return { loggedIn, adapterReady: false, readOnlyMember: (await getLocal('scheduler')).readOnlyMember, platforms: [] };

  if (loggedIn && Date.now() - bindingsFetchedAt > BINDINGS_REFRESH_MS) {
    await refreshBindings()
      .then(() => (bindingsFetchedAt = Date.now()))
      .catch((e: unknown) => log('warn', { event: 'bindings.refresh-failed', code: e instanceof NotLoggedInError ? 'NOT_LOGGED_IN' : 'ERROR' }));
  }
  const platforms: PlatformPanel[] = [];
  for (const a of list) platforms.push(await panelOf(a));
  return { loggedIn: (await getLocal('auth')) !== null, adapterReady: true, readOnlyMember: (await getLocal('scheduler')).readOnlyMember, platforms };
}

async function ok(extra: Partial<Extract<PopupResponse, { ok: true }>> = {}): Promise<PopupResponse> {
  return { ok: true, state: await buildState(), ...extra };
}

/** 发起一轮后在后台推进，不等它结束 */
function runInBackground(): void {
  void runAndRefresh().catch((e: unknown) => log('error', { event: 'pump.failed', code: e instanceof Error ? e.name : 'unknown' }));
}

export async function handlePopup(req: PopupRequest): Promise<PopupResponse> {
  switch (req.type) {
    case 'STATE':
      return ok();
    case 'LOGIN':
      await openConnectPage();
      return ok();
    case 'LOGOUT':
      await logout();
      bindingsFetchedAt = 0;
      await refreshBadge().catch(() => undefined);
      return ok();
    case 'BIND':
    case 'TRANSFER': {
      const adapter = getAdapter(req.platform);
      const store = adapter ? await adapter.detectStore() : null;
      if (!adapter || !store) return { ok: false, message: '没有识别到已登录的店铺，请先登录平台的商家后台' };
      const r = req.type === 'BIND' ? await bind(adapter.platform, store) : await transfer(adapter.platform, store);
      bindingsFetchedAt = Date.now();
      if (r.kind === 'BOUND') runInBackground();
      return ok({ bind: r });
    }
    case 'SYNC_NOW': {
      const r = await startRound({ platform: req.platform, purpose: 'MANUAL' });
      runInBackground();
      if (r.kind === 'SKIPPED') return { ok: false, message: SKIP_MESSAGE[r.reason] };
      if (r.kind === 'QUEUED') return ok({ notice: '正在回填历史数据，这一段完成后马上开始同步' });
      return ok();
    }
    case 'RETRY_KIND': {
      const adapter = getAdapter(req.platform);
      const binding = adapter ? (await panelOf(adapter)).binding : null;
      if (!binding) return { ok: false, message: '当前登录的店铺还没有绑定' };
      const [kind, subKind] = req.key.split(':') as [ReportKind, string | undefined];
      await clearKindPause(kindKey(binding.storeId, kind, subKind));
      const r = await startRound({ platform: req.platform, purpose: 'MANUAL', only: [req.key] });
      runInBackground();
      if (r.kind === 'SKIPPED') return { ok: false, message: SKIP_MESSAGE[r.reason] };
      return ok();
    }
  }
}

const SKIP_MESSAGE: Record<Extract<Awaited<ReturnType<typeof startRound>>, { kind: 'SKIPPED' }>['reason'], string> = {
  NO_ADAPTER: '这个版本还不能采集这个平台的报表',
  NOT_LOGGED_IN: '请先登录插件',
  READ_ONLY: '当前账号是只读成员，请让管理员连接插件',
  UPGRADE_REQUIRED: '插件版本过低，请升级后再同步',
  PLATFORM_LOGIN_EXPIRED: '平台后台登录已过期，请先登录',
  NO_STORE: '没有识别到已登录的店铺',
  NOT_BOUND: '当前登录的店铺还没有绑定',
  STORE_PAUSED: '这家店铺的同步已暂停：当前登录的店铺与绑定的店铺不一致',
  NOTHING_TO_SYNC: '没有需要同步的报表（相关类别已暂停）',
};
