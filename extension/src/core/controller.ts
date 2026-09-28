import { getLocal } from '../storage/local';
import { getAdapter } from './adapter';
import { logout, openConnectPage } from './auth';
import { bind, bindingFor, refreshBindings, transfer } from './binding';
import { NotLoggedInError } from './api-client';
import { log } from './log';
import type { PopupRequest, PopupResponse, PopupState } from './messages';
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

export async function buildState(): Promise<PopupState> {
  const adapter = getAdapter();
  const loggedIn = (await getLocal('auth')) !== null;
  const sched = await getLocal('scheduler');
  if (!adapter) return { loggedIn, adapterReady: false, login: null, detected: null, binding: null, readOnlyMember: sched.readOnlyMember, status: null };

  if (loggedIn && Date.now() - bindingsFetchedAt > BINDINGS_REFRESH_MS) {
    await refreshBindings()
      .then(() => (bindingsFetchedAt = Date.now()))
      .catch((e: unknown) => log('warn', { event: 'bindings.refresh-failed', code: e instanceof NotLoggedInError ? 'NOT_LOGGED_IN' : 'ERROR' }));
  }
  const login = await adapter.checkLogin().catch(() => null);
  const detected = login?.state === 'OK' ? await adapter.detectStore().catch(() => null) : null;
  const binding = detected ? await bindingFor(adapter.platform, detected.platformStoreId) : null;
  const status = await buildStatus(binding?.storeId ?? null, adapter.targets());
  return { loggedIn: (await getLocal('auth')) !== null, adapterReady: true, login, detected, binding, readOnlyMember: (await getLocal('scheduler')).readOnlyMember, status };
}

async function ok(extra: Partial<Extract<PopupResponse, { ok: true }>> = {}): Promise<PopupResponse> {
  return { ok: true, state: await buildState(), ...extra };
}

/** 发起一轮后在后台推进，不等它结束 */
function runInBackground(): void {
  void runAndRefresh().catch((e: unknown) => log('error', { event: 'pump.failed', code: e instanceof Error ? e.name : 'unknown' }));
}

export async function handlePopup(req: PopupRequest): Promise<PopupResponse> {
  const adapter = getAdapter();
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
      const store = adapter ? await adapter.detectStore() : null;
      if (!adapter || !store) return { ok: false, message: '没有识别到已登录的店铺，请先登录平台的商家后台' };
      const r = req.type === 'BIND' ? await bind(adapter.platform, store) : await transfer(adapter.platform, store);
      bindingsFetchedAt = Date.now();
      if (r.kind === 'BOUND') runInBackground();
      return ok({ bind: r });
    }
    case 'SYNC_NOW': {
      const r = await startRound({ purpose: 'MANUAL' });
      runInBackground();
      if (r.kind === 'SKIPPED') return { ok: false, message: SKIP_MESSAGE[r.reason] };
      if (r.kind === 'QUEUED') return ok({ notice: '正在回填历史数据，这一段完成后马上开始同步' });
      return ok();
    }
    case 'RETRY_KIND': {
      const state = await buildState();
      if (!state.binding) return { ok: false, message: '当前登录的店铺还没有绑定' };
      const [kind, subKind] = req.key.split(':') as [ReportKind, string | undefined];
      await clearKindPause(kindKey(state.binding.storeId, kind, subKind));
      const r = await startRound({ purpose: 'MANUAL', only: [req.key] });
      runInBackground();
      if (r.kind === 'SKIPPED') return { ok: false, message: SKIP_MESSAGE[r.reason] };
      return ok();
    }
  }
}

const SKIP_MESSAGE: Record<Extract<Awaited<ReturnType<typeof startRound>>, { kind: 'SKIPPED' }>['reason'], string> = {
  NO_ADAPTER: '这个版本还不能采集拼多多报表',
  NOT_LOGGED_IN: '请先登录插件',
  READ_ONLY: '当前账号是只读成员，请让管理员连接插件',
  UPGRADE_REQUIRED: '插件版本过低，请升级后再同步',
  PLATFORM_LOGIN_EXPIRED: '拼多多后台登录已过期，请先登录',
  NO_STORE: '没有识别到已登录的拼多多店铺',
  NOT_BOUND: '当前登录的店铺还没有绑定',
  STORE_PAUSED: '这家店铺的同步已暂停：当前登录的店铺与绑定的店铺不一致',
  NOTHING_TO_SYNC: '没有需要同步的报表（相关类别已暂停）',
};
