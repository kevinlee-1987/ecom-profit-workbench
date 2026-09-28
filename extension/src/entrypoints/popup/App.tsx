import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { BindOutcome } from '../../core/binding';
import type { PopupRequest, PopupResponse, PopupState } from '../../core/messages';
import type { KindStatus } from '../../core/status';

/**
 * 弹出面板（002 T020 绑定、T025 立即同步、T032 状态区、T035 回填进度）。
 * 面板不访问平台后台、不改任务状态，一律发消息给 Service Worker；打开期间每 2 秒刷新一次。
 */
async function send(req: PopupRequest): Promise<PopupResponse> {
  return (await browser.runtime.sendMessage(req)) as PopupResponse;
}

const fmtTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function bindMessage(b: BindOutcome | undefined): string {
  switch (b?.kind) {
    case 'TRANSFER_COOLDOWN':
      return '这家店铺 7 天内已经转移过，不能再次转移，请联系客服处理。';
    case 'PLAN_LIMIT':
      return `${b.message}。可以在网页上升级套餐，或先解绑其他店铺。`;
    case 'SHOP_TYPE_CHANGED':
      return b.message;
    case 'RATE_LIMITED':
      return '操作太频繁，请稍后再试。';
    case 'READ_ONLY':
      return '当前账号是只读成员，请让管理员连接插件。';
    case 'NOT_LOGGED_IN':
      return '登录已失效，请重新登录。';
    case 'ERROR':
      return b.message;
    default:
      return '';
  }
}

function KindRow({ k, onRetry }: { k: KindStatus; onRetry: (key: string) => void }) {
  let text: string;
  let tone = 'muted';
  if (k.running) text = '同步中…';
  else if (k.paused) {
    text = k.paused.reason;
    tone = 'danger';
  } else if (k.last && k.last.state !== 'DONE') {
    text = k.last.reason || '同步失败';
    tone = k.consecutiveFailures >= 3 ? 'danger' : 'warn';
  } else if (k.lastSuccessAt) {
    text = `✓ ${fmtTime(k.lastSuccessAt)}${k.lastRowCount !== null ? ` · ${k.lastRowCount} 条` : ''}`;
    tone = 'ok';
  } else text = '等待中';
  const retry = !k.running && (k.paused || k.consecutiveFailures >= 3);
  return (
    <li className="kind" data-kind={k.key}>
      <span className="kind-label">{k.label}</span>
      <span className={`kind-state ${tone}`}>{text}</span>
      {k.last?.sellerMessage && k.last.state === 'DONE' && <span className="kind-note">{k.last.sellerMessage}</span>}
      {retry && (
        <button className="link" onClick={() => onRetry(k.key)}>
          重试
        </button>
      )}
    </li>
  );
}

export function App() {
  const [state, setState] = useState<PopupState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmTransfer, setConfirmTransfer] = useState(false);

  const act = useCallback(async (req: PopupRequest) => {
    setBusy(true);
    setMessage('');
    try {
      const r = await send(req);
      if (!r.ok) setMessage(r.message);
      else {
        setState(r.state);
        if (r.bind?.kind === 'NEEDS_TRANSFER') setConfirmTransfer(true);
        else {
          setConfirmTransfer(false);
          setMessage(r.notice ?? bindMessage(r.bind));
        }
      }
    } catch {
      setMessage('插件后台没有响应，请稍后重试');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      send({ type: 'STATE' })
        .then((r) => alive && r.ok && setState(r.state))
        .catch(() => undefined);
    void load();
    const t = setInterval(() => void load(), 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (!state) return <main className="popup muted">加载中…</main>;

  const status = state.status;
  const alerts = status?.alerts ?? [];

  return (
    <main className="popup">
      <header className="head">
        <h1>拼多多利润助手</h1>
        {state.loggedIn && (
          <button className="link" disabled={busy} onClick={() => void act({ type: 'LOGOUT' })}>
            退出登录
          </button>
        )}
      </header>

      {!state.loggedIn ? (
        <section className="card">
          <p>登录后，插件会只读同步你自己店铺的报表。买家姓名、电话、地址在本地去掉后才上传。</p>
          <button className="primary" disabled={busy} onClick={() => void act({ type: 'LOGIN' })}>
            登录
          </button>
        </section>
      ) : !state.adapterReady ? (
        <section className="card muted">这个版本还不能采集拼多多报表。</section>
      ) : (
        <>
          {state.readOnlyMember && <p className="alert">当前账号是只读成员，不能同步，请让管理员连接插件。</p>}

          {state.login?.state === 'EXPIRED' ? (
            <section className="card" data-testid="need-platform-login">
              <p>没有检测到已登录的拼多多商家后台。登录后才能绑定和同步。</p>
              <a className="primary" href={state.login.loginUrl} target="_blank" rel="noreferrer">
                去登录拼多多
              </a>
            </section>
          ) : state.detected ? (
            <section className="card" data-testid="store-card">
              <div className="store">
                <strong>{state.detected.storeName}</strong>
                <span className="muted">店铺 ID {state.detected.platformStoreId}</span>
              </div>
              {state.binding ? (
                <p className="ok">已绑定{state.binding.syncEnabled ? '' : '（同步已在网页上暂停）'}</p>
              ) : confirmTransfer ? (
                <div className="confirm" role="dialog" aria-label="确认转移">
                  <p>这家店铺已被其他账号绑定。确认转移到当前账号吗？</p>
                  <p className="muted">原账号的历史数据不会转给你，转移后会从头回填 90 天数据；原账号会收到通知。</p>
                  <div className="row">
                    <button className="primary" disabled={busy} onClick={() => void act({ type: 'TRANSFER' })}>
                      确认转移
                    </button>
                    <button disabled={busy} onClick={() => setConfirmTransfer(false)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <button className="primary" disabled={busy || state.readOnlyMember} onClick={() => void act({ type: 'BIND' })}>
                  绑定这家店
                </button>
              )}
            </section>
          ) : (
            <section className="card muted">正在识别当前登录的拼多多店铺…</section>
          )}

          {alerts.length > 0 && (
            <ul className="alerts" data-testid="alerts">
              {alerts.map((a) => (
                <li key={a.kind + (a.retryKey ?? '')} className="alert">
                  {a.message}
                  {a.loginUrl && (
                    <a href={a.loginUrl} target="_blank" rel="noreferrer">
                      去登录
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}

          {state.binding && status && (
            <section className="sync">
              <div className="row between">
                <strong>同步状态</strong>
                <button className="primary" disabled={busy || status.roundRunning || state.readOnlyMember} onClick={() => void act({ type: 'SYNC_NOW' })}>
                  {status.roundRunning ? '同步中…' : '立即同步'}
                </button>
              </div>
              {status.backfill && status.backfill.doneDays < status.backfill.totalDays && (
                <p className="muted" data-testid="backfill">
                  历史数据回填 {status.backfill.doneDays}/{status.backfill.totalDays} 天
                </p>
              )}
              <ul className="kinds">
                {status.kinds.map((k) => (
                  <KindRow key={k.key} k={k} onRetry={(key) => void act({ type: 'RETRY_KIND', key })} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </main>
  );
}
